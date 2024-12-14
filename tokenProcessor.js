// File: tokenProcessor.js
import fetch from 'node-fetch';
import axios from 'axios';
import DiscordNotifier from './discordNotifier.js';

class TokenProcessor {
    constructor() {
        if (!process.env.SOLANATRACKER_API_KEY) {
            throw new Error('SOLANATRACKER_API_KEY not configured in .env');
        }
        
        this.solanaTrackerApiKey = process.env.SOLANATRACKER_API_KEY;
        this.discordNotifier = new DiscordNotifier();
    }

    async getTokenInfo(mintAddress) {
        try {
            const response = await fetch(
                `https://frontend-api.pump.fun/coins/${mintAddress}`
            );

            if (!response.ok) {
                throw new Error(`API response error: ${response.statusText}`);
            }

            const tokenInfo = await response.json();
            
            // Extract and format specific fields
            return {
                name: tokenInfo.name,
                symbol: tokenInfo.symbol,
                description: tokenInfo.description,
                image: tokenInfo.image_uri,
                video: tokenInfo.video_uri,
                uri: tokenInfo.metadata_uri,
                creator: tokenInfo.creator,
                createdOn: new Date(tokenInfo.created_timestamp).toLocaleString(),
                social: {
                    twitter: tokenInfo.twitter,
                    telegram: tokenInfo.telegram,
                    website: tokenInfo.website
                },
                bondingCurve: tokenInfo.bonding_curve,
                associatedBondingCurve: tokenInfo.associated_bonding_curve,
                raydiumPool: tokenInfo.raydium_pool,
                totalSupply: tokenInfo.total_supply,
                marketCap: tokenInfo.usd_market_cap,
                isComplete: tokenInfo.complete,
                isLive: tokenInfo.is_currently_live
            };
        } catch (error) {
            console.error('❌ Error fetching token info:', error);
            return null;
        }
    }

    async getTokenHolders(mintAddress) {
        try {
            console.log(`\n📊 Fetching holders for ${mintAddress} from SolanaTracker...`);
            const response = await fetch(`https://data.solanatracker.io/tokens/${mintAddress}/holders/top`, {
                method: 'GET',
                headers: {
                    'x-api-key': this.solanaTrackerApiKey,
                    'Accept': 'application/json'
                }
            });

            if (!response.ok) {
                throw new Error(`API response error: ${response.status} ${response.statusText}`);
            }

            const data = await response.json();
            
            if (!Array.isArray(data)) {
                console.log('❌ Response is not an array:', typeof data, data);
                return [];
            }
            
            console.log(`✅ Found ${data.length} holders`);
            return data.map(holder => ({
                wallet: holder.address,
                percentage: holder.percentage.toFixed(2),
                amount: holder.amount,
                valueUsd: holder.value.usd,
                valueQuote: holder.value.quote
            }));
        } catch (error) {
            console.error('❌ Error fetching token holders:', error.message);
            return [];
        }
    }

    async processWalletWithRetry(holder, maxRetries = 2) {
        for (let attempt = 1; attempt <= maxRetries; attempt++) {
            try {
                console.log(`📍 Fetching wallet data for ${holder.wallet.slice(0, 4)}...${holder.wallet.slice(-4)} (attempt ${attempt}/${maxRetries})`);
                const response = await fetch(`https://data.solanatracker.io/wallet/${holder.wallet}`, {
                    method: 'GET',
                    headers: {
                        'x-api-key': this.solanaTrackerApiKey,
                        'Accept': 'application/json'
                    }
                });

                if (!response.ok) {
                    throw new Error(`API response error: ${response.status} ${response.statusText}`);
                }

                const data = await response.json();
                console.log(`✅ Successfully processed wallet ${holder.wallet.slice(0, 4)}...${holder.wallet.slice(-4)}`);
                
                // Get significant token holdings
                const significantHoldings = data.tokens
                    ?.filter(token => token.value > 30000)
                    .map(token => ({
                        symbol: token.token.symbol,
                        balance: token.balance,
                        valueUsd: token.value
                    })) || [];

                return {
                    ...holder,
                    significantHoldings,
                    totalSOL: data.totalSol || 0,
                    totalValue: data.total || 0
                };
            } catch (error) {
                console.log(`❌ Error fetching wallet ${holder.wallet} (attempt ${attempt}/${maxRetries}): ${error.message}`);
                if (attempt < maxRetries) {
                    const delay = 1000 * attempt;
                    console.log(`⏳ Retrying wallet ${holder.wallet} in ${delay}ms`);
                    await new Promise(resolve => setTimeout(resolve, delay));
                } else {
                    return {
                        ...holder,
                        significantHoldings: [],
                        totalSOL: 0,
                        totalValue: holder.valueUsd || 0
                    };
                }
            }
        }
    }

    async processHoldersInChunks(mintAddress, chunkSize = 3) {
        try {
            console.log(`\n🔍 Starting holder processing for ${mintAddress}`);
            const holders = await this.getTokenHolders(mintAddress);
            if (!holders?.length) {
                console.log('❌ No holders found to process');
                return [];
            }

            console.log(`\n📦 Processing ${holders.length} holders in chunks of ${chunkSize}...`);
            const processedHolders = [];

            for (let i = 0; i < holders.length; i += chunkSize) {
                const chunk = holders.slice(i, i + chunkSize);
                console.log(`\n🔄 Processing chunk ${Math.floor(i/chunkSize) + 1}/${Math.ceil(holders.length/chunkSize)} (${chunk.length} holders)`);
                
                const chunkResults = await Promise.all(
                    chunk.map(holder => this.processWalletWithRetry(holder))
                );

                processedHolders.push(...chunkResults.filter(Boolean));

                if (i + chunkSize < holders.length) {
                    await new Promise(resolve => setTimeout(resolve, 1000));
                }
            }

            // Filter holders with significant positions
            const significantHolders = processedHolders
                .filter(holder => {
                    const hasSignificantHoldings = holder.significantHoldings.length > 0;
                    const isTopFive = processedHolders.indexOf(holder) < 5;
                    return hasSignificantHoldings || isTopFive;
                })
                .slice(0, 5); // Limit to max 5 holders

            console.log(`\n✅ Found ${significantHolders.length} relevant holders`);
            return significantHolders;
        } catch (error) {
            console.error('❌ Error in processHoldersInChunks:', error.message);
            return [];
        }
    }

    async processEvent(event, slot, signature) {
        const mintAddress = event.mint?.toString();
        if (!mintAddress) {
            console.error('No mint address found in event');
            return null;
        }

        try {
            console.log('\n🔄 Starting event processing...');
            
            const [tokenInfo, holders] = await Promise.all([
                this.getTokenInfo(mintAddress),
                this.processHoldersInChunks(mintAddress)
            ]);

            if (!tokenInfo) {
                throw new Error('Failed to fetch token info');
            }

            // Fetch creator stats
            const creatorStats = await this.getCreatorStats(tokenInfo.creator);

            const processedData = {
                timestamp: new Date().toISOString(),
                slot,
                signature,
                mintAddress,
                tokenInfo,
                holders: holders || [],
                creatorStats, // Add creator stats to processed data
                event
            };
            
            console.log('\n📨 Sending Discord notification...');
            const embed = await this.discordNotifier.sendTokenNotification(processedData);
            console.log('✅ Discord notification sent successfully');
            
            return processedData;
        } catch (error) {
            console.error('❌ Error in processEvent:', error);
            return null;
        }
    }

    async getCreatorStats(creatorAddress) {
        try {
            console.log(`\n📊 Fetching creator stats for: ${creatorAddress}`);
            const response = await fetch(
                `https://frontend-api.pump.fun/coins/user-created-coins/${creatorAddress}?offset=0&limit=100&includeNsfw=false`,
                {
                    method: 'GET',
                    headers: {
                        'Accept': 'application/json'
                    }
                }
            );

            if (!response.ok) {
                throw new Error(`API response error: ${response.statusText}`);
            }

            const coins = await response.json();
            
            // Calculate stats
            const totalCoins = coins.length;
            const highestMarketCap = coins.reduce((max, coin) => {
                return coin.market_cap > max.marketCap ? {
                    marketCap: coin.market_cap,
                    name: coin.name,
                    symbol: coin.symbol
                } : max;
            }, { marketCap: 0, name: 'None', symbol: 'None' });

            return {
                totalCoins,
                highestMarketCap,
                recentCoins: coins.slice(0, 3) // Get 3 most recent coins
            };
        } catch (error) {
            console.error('Error fetching creator stats:', error);
            return null;
        }
    }
}

export default TokenProcessor;
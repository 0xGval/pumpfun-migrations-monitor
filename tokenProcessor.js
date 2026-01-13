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

    async getTokenInfo(mintAddress, retries = 3) {
        for (let attempt = 1; attempt <= retries; attempt++) {
            try {
                // Small delay for newly migrated tokens (API may not have data yet)
                if (attempt > 1) {
                    console.log(`⏳ Retry ${attempt}/${retries} for token info in 2s...`);
                    await new Promise(resolve => setTimeout(resolve, 2000));
                }

                const response = await fetch(
                    `https://frontend-api-v3.pump.fun/coins/${mintAddress}`
                );

                if (!response.ok) {
                    throw new Error(`API response error: ${response.statusText}`);
                }

                const text = await response.text();
                if (!text || text.trim() === '') {
                    throw new Error('Empty response from API');
                }

                const tokenInfo = JSON.parse(text);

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
                    pumpSwapPool: tokenInfo.pump_swap_pool,
                    raydiumPool: tokenInfo.raydium_pool,
                    totalSupply: tokenInfo.total_supply,
                    marketCap: tokenInfo.usd_market_cap || tokenInfo.market_cap,
                    isComplete: tokenInfo.complete,
                    isLive: tokenInfo.is_currently_live
                };
            } catch (error) {
                console.error(`❌ Error fetching token info (attempt ${attempt}/${retries}):`, error.message);
                if (attempt === retries) {
                    return null;
                }
            }
        }
        return null;
    }

    async getTokenHolders(mintAddress) {
        try {
            console.log(`\n📊 Fetching top 10 holders for ${mintAddress} from SolanaTracker...`);
            const response = await fetch(`https://data.solanatracker.io/tokens/${mintAddress}/holders/top?limit=10`, {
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

    async processHoldersInChunks(mintAddress) {
        try {
            console.log(`\n🔍 Starting holder processing for ${mintAddress}`);
            const holders = await this.getTokenHolders(mintAddress);
            if (!holders?.length) {
                console.log('❌ No holders found to process');
                return [];
            }

            console.log(`\n📦 Processing ${holders.length} holders in parallel...`);

            // Process all wallets in parallel
            const processedHolders = await Promise.all(
                holders.map(holder => this.processWalletWithRetry(holder))
            );

            // Filter out null results and holders with significant positions
            const validHolders = processedHolders.filter(Boolean);
            const significantHolders = validHolders
                .filter(holder => {
                    const hasSignificantHoldings = holder.significantHoldings.length > 0;
                    const isTopFive = validHolders.indexOf(holder) < 5;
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

            // First get token info to get creator address
            const tokenInfo = await this.getTokenInfo(mintAddress);

            if (!tokenInfo) {
                throw new Error('Failed to fetch token info');
            }

            // Then fetch holders, creator stats and creator balance in parallel
            const [holders, creatorStats, creatorBalance] = await Promise.all([
                this.processHoldersInChunks(mintAddress),
                this.getCreatorStats(tokenInfo.creator, mintAddress),
                this.getWalletBalance(tokenInfo.creator)
            ]);

            const processedData = {
                timestamp: new Date().toISOString(),
                slot,
                signature,
                mintAddress,
                tokenInfo,
                holders: holders || [],
                creatorStats,
                creatorBalance,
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

    async getWalletBalance(walletAddress) {
        try {
            console.log(`\n💰 Fetching SOL balance for ${walletAddress.slice(0, 4)}...${walletAddress.slice(-4)}`);
            const response = await fetch(`https://data.solanatracker.io/wallet/${walletAddress}`, {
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
            console.log(`✅ Creator balance: ${data.totalSol?.toFixed(2) || 0} SOL`);
            return data.totalSol || 0;
        } catch (error) {
            console.error('❌ Error fetching wallet balance:', error.message);
            return null;
        }
    }

    async getCreatorStats(creatorAddress, currentMint = null) {
        try {
            console.log(`\n📊 Fetching creator stats for: ${creatorAddress}`);
            const response = await fetch(
                `https://frontend-api-v3.pump.fun/coins/user-created-coins/${creatorAddress}?offset=0&limit=100&includeNsfw=false`,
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

            const data = await response.json();
            const coins = data.coins || data || [];

            if (!Array.isArray(coins)) {
                console.log('⚠️ Unexpected creator coins response format');
                return null;
            }

            // Filter out current token and remove duplicates by mint address
            const otherCoins = coins
                .filter(coin => coin.mint !== currentMint)
                .filter((coin, index, self) =>
                    index === self.findIndex(c => c.mint === coin.mint)
                );

            // Calculate stats (use usd_market_cap for USD values)
            const totalCoins = coins.length;

            // Best performing from OTHER tokens (not the current one)
            const highestMarketCap = otherCoins.reduce((max, coin) => {
                const coinMc = coin.usd_market_cap || coin.market_cap || 0;
                return coinMc > max.marketCap ? {
                    marketCap: coinMc,
                    name: coin.name,
                    symbol: coin.symbol
                } : max;
            }, { marketCap: 0, name: 'None', symbol: 'None' });

            // Recent coins excluding current token, with usd_market_cap
            const recentCoins = otherCoins.slice(0, 3).map(coin => ({
                ...coin,
                market_cap: coin.usd_market_cap || coin.market_cap || 0
            }));

            return {
                totalCoins,
                highestMarketCap,
                recentCoins
            };
        } catch (error) {
            console.error('Error fetching creator stats:', error);
            return null;
        }
    }
}

export default TokenProcessor;
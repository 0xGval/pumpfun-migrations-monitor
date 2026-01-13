import { WebhookClient, EmbedBuilder } from 'discord.js';
import dotenv from 'dotenv';

dotenv.config();

class DiscordNotifier {
    constructor() {
        if (!process.env.DISCORD_WEBHOOK_URL) {
            throw new Error('DISCORD_WEBHOOK_URL not configured');
        }
        this.webhook = new WebhookClient({ url: process.env.DISCORD_WEBHOOK_URL });
    }

    async sendTokenNotification(processedData) {
        try {
            console.log('\n🔨 Building Discord embed...');
            const { tokenInfo, mintAddress, holders } = processedData;
            
            const embed = new EmbedBuilder()
                .setColor(0x0099FF)
                .setTitle(`${tokenInfo.name} (${tokenInfo.symbol.trim()}) migration started!`)
                .setThumbnail(tokenInfo.image)
                
                // Token Address - with code block
                .addFields({
                    name: 'Token',
                    value: `\`\`\`${mintAddress}\`\`\``, // Using triple backticks for code block
                    inline: false
                })
                
                // Token Details - with backticks and clickable creator address
                .addFields({
                    name: '📊 Token Details',
                    value: [
                        `Deployer: \`${tokenInfo.creator.slice(0, 4)}...${tokenInfo.creator.slice(-4)}\` ([View](https://solscan.io/account/${tokenInfo.creator}))`,
                        `Deployer Balance: \`${processedData.creatorBalance !== null ? processedData.creatorBalance.toFixed(2) : 'N/A'} SOL\``,
                        `Created on: \`${tokenInfo.createdOn}\``,
                        `Market Cap: \`$${tokenInfo.marketCap.toLocaleString('en-US', {maximumFractionDigits: 2})}\``
                    ].join('\n'),
                    inline: false
                });

            // Add Creator History section if available
            if (processedData.creatorStats) {
                // Filter out the current token from recent coins
                const otherCoins = processedData.creatorStats.recentCoins.filter(
                    coin => coin.mint !== mintAddress
                );

                // Check if dev has created more than just this token
                const hasOtherTokens = otherCoins.length > 0;

                const historyLines = [
                    `Total Tokens Created: \`${processedData.creatorStats.totalCoins}\``
                ];

                // Only show best performing if there are OTHER tokens (otherwise it's this same token)
                if (hasOtherTokens && processedData.creatorStats.highestMarketCap.marketCap > 0) {
                    historyLines.push(
                        `Best Performing: \`${processedData.creatorStats.highestMarketCap.name} (${processedData.creatorStats.highestMarketCap.symbol})\``,
                        `Highest MC: \`$${processedData.creatorStats.highestMarketCap.marketCap.toLocaleString('en-US', {maximumFractionDigits: 2})}\``
                    );

                    historyLines.push(
                        '',
                        '📅 Previous Tokens:',
                        ...otherCoins.slice(0, 3).map(coin =>
                            `• ${coin.name} (${coin.symbol}) - MC: \`$${coin.market_cap.toLocaleString('en-US', {maximumFractionDigits: 2})}\``
                        )
                    );
                }

                embed.addFields({
                    name: "👑 Creator History",
                    value: historyLines.join('\n'),
                    inline: false
                });
            }

            // Add Top Holders (only those with significant holdings)
            const relevantHolders = holders.filter(holder =>
                holder.significantHoldings.some(h => h.valueUsd > 30000)
            );

            // Add section title if there are relevant holders
            if (relevantHolders.length > 0) {
                embed.addFields({
                    name: '👥 Top Holders',
                    value: '\u200b',
                    inline: false
                });
            }

            for (let i = 0; i < relevantHolders.length; i++) {
                const holder = relevantHolders[i];
                const significantTokens = holder.significantHoldings
                    .filter(h => h.valueUsd > 30000)
                    .map(h => `\`${h.symbol}\`($${(h.valueUsd/1000).toFixed(1)}k)`)
                    .join(', ');

                if (significantTokens) {
                    const holderPosition = `#${i + 1} \`${holder.wallet.slice(0, 4)}...${holder.wallet.slice(-4)}\` | \`${holder.percentage}%\``;
                    const holderValue = `💰 \`${holder.totalSOL?.toFixed(2) || '0.00'} SOL\``;
                    
                    embed.addFields({
                        name: holderPosition,
                        value: `${holderValue}\n📈 ${significantTokens}`,
                        inline: false
                    });
                }
            }
            
            // Quick Links Section
            const poolAddress = tokenInfo.pumpSwapPool || tokenInfo.raydiumPool;
            const quickLinks = [
                `[PF](https://pump.fun/coin/${mintAddress})`,
                poolAddress ? `[AXIOM](https://axiom.trade/meme/${poolAddress}?chain=sol)` : null,
                `[BMAP](https://app.bubblemaps.io/sol/token/${mintAddress})`
            ].filter(Boolean);

            embed.addFields({
                name: '🔍 Quick Links',
                value: quickLinks.join(' | '),
                inline: false
            });

            // Links Section
            embed.addFields({
                name: '🔗 Links',
                value: [
                    tokenInfo.social.twitter ? `[Twitter](${tokenInfo.social.twitter})` : null,
                    tokenInfo.social.telegram ? `[Telegram](${tokenInfo.social.telegram})` : null,
                    tokenInfo.social.website ? `[Website](${tokenInfo.social.website})` : null
                ].filter(Boolean).join(' | ') || 'No links available',
                inline: false
            });

            console.log('📤 Sending to Discord webhook...');
            await this.webhook.send({
                embeds: [embed]
            });
            
            console.log('✅ Discord notification sent');
            return true;
        } catch (error) {
            console.error('❌ Error sending Discord notification:', error);
            throw error;
        }
    }
}

export default DiscordNotifier; 
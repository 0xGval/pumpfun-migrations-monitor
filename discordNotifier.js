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
                        `Created on: \`${tokenInfo.createdOn}\``,
                        `Market Cap: \`$${tokenInfo.marketCap.toLocaleString('en-US', {maximumFractionDigits: 2})}\``
                    ].join('\n'),
                    inline: false
                });

            // Add Creator History section if available
            if (processedData.creatorStats) {
                embed.addFields({
                    name: "👑 Creator History",
                    value: [
                        `Total Tokens Created: \`${processedData.creatorStats.totalCoins}\``,
                        `Best Performing: \`${processedData.creatorStats.highestMarketCap.name} (${processedData.creatorStats.highestMarketCap.symbol})\``,
                        `Highest MC: \`$${processedData.creatorStats.highestMarketCap.marketCap.toLocaleString('en-US', {maximumFractionDigits: 2})}\``,
                        '',
                        '📅 Recent Tokens:',
                        ...processedData.creatorStats.recentCoins.map(coin => 
                            `• ${coin.name} (${coin.symbol}) - MC: \`$${coin.market_cap.toLocaleString('en-US', {maximumFractionDigits: 2})}\``
                        )
                    ].join('\n'),
                    inline: false
                });
            }

            // Add Top Holders (only those with significant holdings)
            const relevantHolders = holders.filter(holder => 
                holder.significantHoldings.some(h => h.valueUsd > 30000)
            );

            for (let i = 0; i < relevantHolders.length; i++) {
                const holder = relevantHolders[i];
                const significantTokens = holder.significantHoldings
                    .filter(h => h.valueUsd > 30000)
                    .map(h => `\`${h.symbol}\`($${(h.valueUsd/1000).toFixed(1)}k)`)
                    .join(', ');

                if (significantTokens) {
                    const holderPosition = `#${i + 1} \`${holder.wallet.slice(0, 4)}...${holder.wallet.slice(-4)}\` | \`${holder.percentage}%\``;
                    const holderValue = `💰 \`$${(holder.valueUsd/1000).toFixed(1)}k\` (\`${holder.totalSOL?.toFixed(2) || '0.00'} SOL\`)`;
                    
                    embed.addFields({
                        name: holderPosition,
                        value: `${holderValue}\n📈 ${significantTokens}`,
                        inline: false
                    });
                }
            }
            
            // Quick Links Section
            embed.addFields({
                name: '🔍 Quick Links',
                value: [
                    `[PF](https://pump.fun/coin/${mintAddress})`,
                    `[PHO](https://photon-sol.tinyastro.io/en/lp/${mintAddress})`,
                    `[BULL](https://bullx.io/terminal?chainId=1399811149&address=${mintAddress})`,
                    `[BMAP](https://app.bubblemaps.io/sol/token/${mintAddress})`
                ].join(' | '),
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
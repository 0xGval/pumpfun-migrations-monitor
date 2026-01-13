# Pump.fun Migration Tracker

A real-time monitoring system for Solana's Pump.fun platform that tracks token migrations and sends detailed analytics to Discord.

## Features

- Real-time monitoring of Pump.fun token migrations via WebSocket
- Token holder analysis with significant holdings detection
- Creator history and statistics tracking
- Deployer wallet balance monitoring
- Discord notifications with comprehensive token data

## Requirements

- Node.js 18.x or higher
- Helius RPC API key
- SolanaTracker API key
- Discord webhook URL

## Installation

1. Clone the repository:
```bash
git clone https://github.com/0xGval/pumpfun-migrations-monitor.git
cd pumpfun-migrations-monitor
```

2. Install dependencies:
```bash
npm install
```

3. Configure environment variables:
```bash
cp .env.sample .env
```

Edit `.env` with your API keys:
```
HELIUS_RPC_URL=https://mainnet.helius-rpc.com/?api-key=YOUR_KEY
SOLANATRACKER_API_KEY=YOUR_KEY
DISCORD_WEBHOOK_URL=https://discord.com/api/webhooks/...
```

## Usage

### Development

```bash
# WebSocket listener (recommended)
npm run dev:ws

# RPC-based listener (alternative)
npm run dev
```

### Production

```bash
npm run start:ws
```

## Project Structure

```
pumpfun-migrations-monitor/
├── listenWs.js          # WebSocket-based event listener (primary)
├── listen.js            # RPC-based event listener (alternative)
├── tokenProcessor.js    # Token data processing and API calls
├── discordNotifier.js   # Discord embed formatting and sending
├── package.json         # Project configuration
├── .env.sample          # Environment variables template
└── Procfile             # Deployment configuration
```

## How It Works

1. **Event Detection**: Connects to Solana via Helius WebSocket and subscribes to Pump.fun program logs
2. **Data Collection**: When a migration is detected, fetches token info, holder data, and creator statistics in parallel
3. **Analysis**: Identifies top holders with significant positions (>$30k USD)
4. **Notification**: Sends formatted Discord embed with token details, holder analysis, and quick links

## Discord Notification Contents

- Token name, symbol, and address
- Deployer address and SOL balance
- Market cap and creation date
- Creator history (total tokens, best performing)
- Top holders with significant holdings
- Quick links to Pump.fun, Axiom, and BubbleMaps
- Social media links (Twitter, Telegram, Website)

## API Dependencies

- **Pump.fun API**: Token metadata and creator history
- **SolanaTracker API**: Holder data and wallet balances
- **Helius RPC**: Solana blockchain connection

## License

MIT

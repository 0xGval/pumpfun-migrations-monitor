// File: listen.js
import dotenv from "dotenv";
import { Connection, Keypair } from "@solana/web3.js";
import { PumpFunSDK } from "pumpdotfun-sdk";
import { Wallet } from "@coral-xyz/anchor";
import { AnchorProvider } from "@coral-xyz/anchor";
import fs from 'fs/promises';
import path from 'path';
import TokenProcessor from './tokenProcessor.js';

dotenv.config();

// Basic wallet implementation
class BasicWallet {
    constructor(keypair) {
        this.payer = keypair;
    }
    async signTransaction(tx) {
        tx.partialSign(this.payer);
        return tx;
    }
    async signAllTransactions(txs) {
        return txs.map((tx) => {
            tx.partialSign(this.payer);
            return tx;
        });
    }
    get publicKey() {
        return this.payer.publicKey;
    }
}

class EventLogger {
    constructor() {
        this.logDir = './logs';
        this.eventsFile = path.join(this.logDir, 'events.json');
        this.statsFile = path.join(this.logDir, 'stats.json');
        this.tokenProcessor = new TokenProcessor();
        this.stats = {
            startTime: new Date().toISOString(),
            totalEvents: 0,
            lastEventTime: null,
            uniqueMints: new Set(),
            processedEvents: 0,
            failedProcessing: 0
        };
    }

    async init() {
        try {
            await fs.mkdir(this.logDir, { recursive: true });
        } catch (error) {
            console.error('Error creating log directory:', error);
        }
    }

    async logEvent(event, slot, signature) {
        const timestamp = new Date().toISOString();
        const eventData = {
            timestamp,
            event,
            slot,
            signature,
            user: event.user?.toString(),
            mint: event.mint?.toString(),
            blockTime: event.blockTime
        };

        // Update stats
        this.stats.totalEvents++;
        this.stats.lastEventTime = timestamp;
        if (event.mint) {
            this.stats.uniqueMints.add(event.mint.toString());
        }

        // Process event in background
        this.tokenProcessor.processEvent(event, slot, signature)
            .then(processed => {
                if (processed) this.stats.processedEvents++;
                else this.stats.failedProcessing++;
            })
            .catch(error => {
                console.error('Processing error:', error);
                this.stats.failedProcessing++;
            });

        // Clean console output
        console.clear();
        console.log('\nNew COMPLETE Event Detected>');
        console.log('');
        console.log(`Block: ${slot}`);
        console.log(`User:  ${event.user?.toString()}`);
        console.log(`Mint:  ${event.mint?.toString()}`);
        console.log(`Time:  ${new Date().toLocaleTimeString()}`);
        console.log('');

        // Save to file
        try {
            await fs.appendFile(
                this.eventsFile,
                JSON.stringify(eventData) + '\n'
            );
            await this.saveStats();
        } catch (error) {
            console.error('Error saving event:', error);
        }
    }

    async saveStats() {
        const statsData = {
            ...this.stats,
            uniqueMints: Array.from(this.stats.uniqueMints),
            runningTime: this.getRunningTime(),
            eventsPerHour: this.calculateEventsPerHour(),
            processingSuccess: (this.stats.processedEvents / (this.stats.processedEvents + this.stats.failedProcessing) * 100).toFixed(2) + '%'
        };

        try {
            await fs.writeFile(
                this.statsFile,
                JSON.stringify(statsData, null, 2)
            );
        } catch (error) {
            console.error('Error saving stats:', error);
        }
    }

    getRunningTime() {
        const startTime = new Date(this.stats.startTime);
        const now = new Date();
        const diff = now - startTime;
        return {
            hours: Math.floor(diff / 3600000),
            minutes: Math.floor((diff % 3600000) / 60000),
            seconds: Math.floor((diff % 60000) / 1000),
        };
    }

    calculateEventsPerHour() {
        const startTime = new Date(this.stats.startTime);
        const now = new Date();
        const hours = (now - startTime) / 3600000;
        return hours > 0 ? this.stats.totalEvents / hours : 0;
    }
}

class ConnectionManager {
    constructor(rpcUrl) {
        this.rpcUrl = rpcUrl;
        this.connection = null;
        this.retryCount = 0;
        this.maxRetries = 5;
        this.retryDelay = 5000;
    }

    async getConnection() {
        if (!this.connection) {
            this.connection = new Connection(this.rpcUrl, {
                commitment: 'confirmed',
                wsEndpoint: this.rpcUrl.replace('https', 'wss'),
                confirmTransactionInitialTimeout: 60000,
            });
        }
        return this.connection;
    }

    async reconnect() {
        if (this.retryCount >= this.maxRetries) {
            throw new Error('Max reconnection attempts reached');
        }

        console.log(`Attempting to reconnect (attempt ${this.retryCount + 1}/${this.maxRetries})...`);
        await new Promise(resolve => setTimeout(resolve, this.retryDelay));
        this.retryCount++;
        this.connection = null;
        return this.getConnection();
    }
}

const setupEventListeners = async (sdk, logger) => {
    return sdk.addEventListener("completeEvent", async (event, slot, signature) => {
        try {
            await logger.logEvent(event, slot, signature);
            return true;
        } catch (error) {
            console.error('Error handling event:', error);
        }
    });
};

const main = async () => {
    const logger = new EventLogger();
    await logger.init();

    try {
        if (!process.env.HELIUS_RPC_URL) {
            throw new Error("Please set HELIUS_RPC_URL in .env file");
        }

        console.log("Initializing connection manager...");
        const connectionManager = new ConnectionManager(process.env.HELIUS_RPC_URL);
        const connection = await connectionManager.getConnection();

        console.log("Creating provider...");
        const wallet = new BasicWallet(Keypair.generate());
        const provider = new AnchorProvider(connection, wallet, {
            commitment: "confirmed",
            preflightCommitment: "confirmed",
        });

        console.log("Initializing SDK...");
        const sdk = new PumpFunSDK(provider);

        console.log("Setting up event listeners...");
        const eventId = await setupEventListeners(sdk, logger);

        const cleanup = () => {
            console.log("\nStopping listener...");
            sdk.removeEventListener(eventId);
            process.exit();
        };

        process.on('SIGINT', cleanup);
        process.on('SIGTERM', cleanup);
        process.on('uncaughtException', (error) => {
            console.error('Uncaught exception:', error);
            cleanup();
        });

        setInterval(async () => {
            const stats = logger.getRunningTime();
            console.log(`\nStats Update:`);
            console.log(`Running for ${stats.hours}h ${stats.minutes}m ${stats.seconds}s`);
            console.log(`Total events: ${logger.stats.totalEvents}`);
            console.log(`Processed: ${logger.stats.processedEvents}`);
            console.log(`Failed: ${logger.stats.failedProcessing}`);
            console.log(`Unique mints: ${logger.stats.uniqueMints.size}`);
            console.log(`Events per hour: ${logger.calculateEventsPerHour().toFixed(2)}`);
        }, 300000);

        console.log("\nListener active and logging events to ./logs directory");
        console.log("Press Ctrl+C to exit");

    } catch (error) {
        console.error("Fatal error:", error);
        process.exit(1);
    }
};

main();
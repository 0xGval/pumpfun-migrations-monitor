// File: listenWs.js
// Listener WebSocket per Pump.fun migrations

import dotenv from "dotenv";
import WebSocket from "ws";
import bs58 from "bs58";
import TokenProcessor from "./tokenProcessor.js";

dotenv.config();

// Program IDs
const PROGRAMS = {
    PUMP_MAIN: "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
    PUMP_MIGRATION: "39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg"
};

// System programs to ignore (not real tokens)
const SYSTEM_PROGRAMS = new Set([
    "11111111111111111111111111111111",
    "ComputeBudget111111111111111111111111111111",
    "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA",
    "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb",
    "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL",
    "So11111111111111111111111111111111111111112",
    "metaqbxxUerdq28cj1RbAWkYQm3ybzjb6a8bt518x1s",
    "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P",
    "39azUYFWPz3VHgKCf3VChUwbpURdCHRxjWVowf5jUJjg"
]);

// Event discriminators
const CREATE_EVENT_DISCRIMINATOR = Buffer.from([27, 114, 169, 77, 222, 235, 99, 118]);

class PumpListener {
    constructor() {
        this.tokenProcessor = new TokenProcessor();
        this.ws = null;
        this.reconnectAttempts = 0;
        this.maxReconnectAttempts = 10;
        this.reconnectDelay = 5000;
        this.processedSignatures = new Set();

        this.stats = {
            startTime: new Date().toISOString(),
            migrations: 0,
            processedEvents: 0,
            failedEvents: 0,
            lastEventTime: null
        };
    }

    getWssEndpoint() {
        const rpcUrl = process.env.HELIUS_RPC_URL;
        if (!rpcUrl) {
            throw new Error("HELIUS_RPC_URL not set in .env");
        }
        return rpcUrl.replace("https://", "wss://");
    }

    // Parse Pump.fun migration event (19 fields)
    parsePumpMigrateInstruction(data) {
        if (data.length < 8) return null;

        let offset = 8;
        const parsed = {};

        const fields = [
            { name: "timestamp", type: "i64" },
            { name: "index", type: "u16" },
            { name: "creator", type: "publicKey" },
            { name: "baseMint", type: "publicKey" },
            { name: "quoteMint", type: "publicKey" },
            { name: "baseMintDecimals", type: "u8" },
            { name: "quoteMintDecimals", type: "u8" },
            { name: "baseAmountIn", type: "u64" },
            { name: "quoteAmountIn", type: "u64" },
            { name: "poolBaseAmount", type: "u64" },
            { name: "poolQuoteAmount", type: "u64" },
            { name: "minimumLiquidity", type: "u64" },
            { name: "initialLiquidity", type: "u64" },
            { name: "lpTokenAmountOut", type: "u64" },
            { name: "poolBump", type: "u8" },
            { name: "pool", type: "publicKey" },
            { name: "lpMint", type: "publicKey" },
            { name: "userBaseTokenAccount", type: "publicKey" },
            { name: "userQuoteTokenAccount", type: "publicKey" }
        ];

        try {
            for (const field of fields) {
                if (field.type === "publicKey") {
                    const bytes = data.slice(offset, offset + 32);
                    parsed[field.name] = bs58.encode(bytes);
                    offset += 32;
                } else if (field.type === "u64" || field.type === "i64") {
                    parsed[field.name] = data.readBigUInt64LE(offset);
                    offset += 8;
                } else if (field.type === "u16") {
                    parsed[field.name] = data.readUInt16LE(offset);
                    offset += 2;
                } else if (field.type === "u8") {
                    parsed[field.name] = data.readUInt8(offset);
                    offset += 1;
                }
            }
            return parsed;
        } catch (e) {
            return null;
        }
    }

    // Parse create event for new tokens
    parseCreateInstruction(data, isV2 = false) {
        if (data.length < 8) return null;

        let offset = 8;
        const parsed = {};

        const stringFields = ["name", "symbol", "uri"];
        const pubkeyFields = ["mint", "bondingCurve", "user", "creator"];

        try {
            for (const fieldName of stringFields) {
                const length = data.readUInt32LE(offset);
                offset += 4;
                parsed[fieldName] = data.slice(offset, offset + length).toString("utf-8");
                offset += length;
            }

            for (const fieldName of pubkeyFields) {
                const bytes = data.slice(offset, offset + 32);
                parsed[fieldName] = bs58.encode(bytes);
                offset += 32;
            }

            if (isV2 && offset < data.length) {
                parsed.isMayhemMode = Boolean(data.readUInt8(offset));
            } else {
                parsed.isMayhemMode = false;
            }

            parsed.tokenStandard = isV2 ? "token2022" : "legacy";
            return parsed;
        } catch (e) {
            return null;
        }
    }

    isTransactionSuccessful(logs) {
        for (const log of logs) {
            if (log.includes("AnchorError") || log.includes("Error:") || log.includes("failed")) {
                return false;
            }
        }
        return true;
    }

    async handleMigrationEvent(logData, signature) {
        if (this.processedSignatures.has(signature)) return;

        const logs = logData.logs || [];
        const hasMigrate = logs.some(log => log.includes("Instruction: Migrate"));
        const alreadyMigrated = logs.some(log => log.includes("Bonding curve already migrated"));

        if (!hasMigrate || alreadyMigrated) return;

        for (const log of logs) {
            if (log.startsWith("Program data:")) {
                try {
                    const encoded = log.split(": ")[1];
                    const decoded = Buffer.from(encoded, "base64");
                    const parsed = this.parsePumpMigrateInstruction(decoded);

                    if (parsed && parsed.baseMint) {
                        this.processedSignatures.add(signature);
                        this.stats.migrations++;
                        this.stats.lastEventTime = new Date().toISOString();

                        console.log("\n" + "=".repeat(80));
                        console.log("🚀 PUMP.FUN MIGRATION DETECTED");
                        console.log("=".repeat(80));
                        console.log(`Token Mint:  ${parsed.baseMint}`);
                        console.log(`Pool:        ${parsed.pool}`);
                        console.log(`Creator:     ${parsed.creator}`);
                        console.log(`Liquidity:   ${parsed.initialLiquidity}`);
                        console.log(`Signature:   ${signature}`);
                        console.log(`Time:        ${new Date().toLocaleTimeString()}`);
                        console.log("=".repeat(80));

                        await this.processToken(parsed.baseMint, parsed.creator, parsed.pool, signature);
                    }
                } catch (e) {
                    console.error("[ERROR] Failed to decode Pump data:", e.message);
                }
            }
        }
    }

    async handleNewTokenEvent(logData, signature) {
        const logs = logData.logs || [];

        const isCreate = logs.some(log => log.includes("Instruction: Create") && !log.includes("CreateV2"));
        const isCreateV2 = logs.some(log => log.includes("Instruction: CreateV2"));

        if (!isCreate && !isCreateV2) return;

        for (const log of logs) {
            if (log.startsWith("Program data:")) {
                try {
                    const encoded = log.split(": ")[1];
                    const decoded = Buffer.from(encoded, "base64");

                    if (decoded.length < 8) continue;
                    const discriminator = decoded.slice(0, 8);
                    if (!discriminator.equals(CREATE_EVENT_DISCRIMINATOR)) continue;

                    const parsed = this.parseCreateInstruction(decoded, isCreateV2);

                    if (parsed && parsed.name) {
                        console.log("\n" + "=".repeat(80));
                        console.log("🎯 NEW TOKEN CREATED");
                        console.log("=".repeat(80));
                        console.log(`Name:        ${parsed.name}`);
                        console.log(`Symbol:      ${parsed.symbol}`);
                        console.log(`Mint:        ${parsed.mint}`);
                        console.log(`Creator:     ${parsed.creator}`);
                        console.log(`Standard:    ${parsed.tokenStandard}`);
                        console.log(`Mayhem:      ${parsed.isMayhemMode}`);
                        console.log(`Signature:   ${signature}`);
                        console.log("=".repeat(80));
                    }
                } catch (e) {
                    console.error("[ERROR] Failed to parse create event:", e.message);
                }
            }
        }
    }

    async processToken(mintAddress, creator, pool, signature) {
        try {
            const event = {
                user: creator,
                mint: mintAddress,
                bondingCurve: pool
            };

            const processed = await this.tokenProcessor.processEvent(event, 0, signature);
            if (processed) {
                this.stats.processedEvents++;
                console.log(`✅ Token processed`);
            } else {
                this.stats.failedEvents++;
            }
        } catch (err) {
            console.error("❌ Processing error:", err.message);
            this.stats.failedEvents++;
        }
    }

    connect(programId, handler) {
        const wssEndpoint = this.getWssEndpoint();
        console.log(`[INFO] Connecting to ${programId.slice(0, 8)}...`);

        this.ws = new WebSocket(wssEndpoint);

        this.ws.on("open", () => {
            console.log(`[INFO] WebSocket connected`);
            this.reconnectAttempts = 0;

            const subscribeMsg = JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "logsSubscribe",
                params: [
                    { mentions: [programId] },
                    { commitment: "processed" }
                ]
            });

            this.ws.send(subscribeMsg);
            console.log(`[INFO] Subscribed to ${programId.slice(0, 8)}...`);
        });

        this.ws.on("message", async (data) => {
            try {
                const message = JSON.parse(data.toString());

                if (message.result !== undefined) {
                    console.log(`[INFO] Subscription confirmed: ${message.result}`);
                    return;
                }

                if (message.method === "logsNotification") {
                    const logData = message.params.result.value;
                    const signature = logData.signature;
                    const logs = logData.logs || [];

                    if (!this.isTransactionSuccessful(logs)) return;

                    await handler(logData, signature);
                }
            } catch (e) {
                console.error(`[ERROR] Message processing failed:`, e.message);
            }
        });

        this.ws.on("error", (error) => {
            console.error(`[ERROR] WebSocket error:`, error.message);
        });

        this.ws.on("close", () => {
            console.log(`[INFO] WebSocket closed`);
            this.reconnect(programId, handler);
        });

        // Ping every 30 seconds to keep connection alive
        const pingInterval = setInterval(() => {
            if (this.ws && this.ws.readyState === WebSocket.OPEN) {
                this.ws.ping();
            }
        }, 30000);

        this.ws.on("close", () => clearInterval(pingInterval));
    }

    reconnect(programId, handler) {
        if (this.reconnectAttempts >= this.maxReconnectAttempts) {
            console.error(`[ERROR] Max reconnection attempts reached`);
            return;
        }

        this.reconnectAttempts++;
        console.log(`[INFO] Reconnecting in ${this.reconnectDelay / 1000}s (attempt ${this.reconnectAttempts}/${this.maxReconnectAttempts})...`);

        setTimeout(() => {
            this.connect(programId, handler);
        }, this.reconnectDelay);
    }

    printStats() {
        const now = new Date();
        const start = new Date(this.stats.startTime);
        const diff = now - start;
        const hours = Math.floor(diff / 3600000);
        const minutes = Math.floor((diff % 3600000) / 60000);
        const seconds = Math.floor((diff % 60000) / 1000);

        console.log("\n" + "=".repeat(40));
        console.log("📊 STATS UPDATE");
        console.log("=".repeat(40));
        console.log(`Running: ${hours}h ${minutes}m ${seconds}s`);
        console.log(`Migrations: ${this.stats.migrations}`);
        console.log(`Processed:  ${this.stats.processedEvents}`);
        console.log(`Failed:     ${this.stats.failedEvents}`);
        console.log("=".repeat(40) + "\n");
    }

    start(mode = "migrations") {
        console.log("\n" + "=".repeat(60));
        console.log("  PUMP.FUN MIGRATION LISTENER");
        console.log("=".repeat(60));
        console.log(`Mode: ${mode}`);
        console.log("=".repeat(60));

        if (mode === "new_tokens") {
            this.connect(
                PROGRAMS.PUMP_MAIN,
                this.handleNewTokenEvent.bind(this)
            );
        } else {
            // Default: migrations
            this.connect(
                PROGRAMS.PUMP_MIGRATION,
                this.handleMigrationEvent.bind(this)
            );
        }

        // Print stats every 5 minutes
        setInterval(() => this.printStats(), 300000);

        // Graceful shutdown
        const cleanup = () => {
            console.log("\n[INFO] Shutting down...");
            if (this.ws) {
                this.ws.close();
            }
            process.exit(0);
        };

        process.on("SIGINT", cleanup);
        process.on("SIGTERM", cleanup);
    }
}

// Main
const listener = new PumpListener();
const mode = process.argv[2] || "migrations";
listener.start(mode);

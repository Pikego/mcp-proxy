import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import axios from 'axios';
import dotenv from 'dotenv';
import fs from 'fs';
import path from 'path';
dotenv.config();
const VNC_CLIENT_URL = process.env.VNC_CLIENT_URL || 'http://localhost:3000';
const VNC_CLIENT_TOKEN = process.env.VNC_CLIENT_TOKEN;
class VncMcpProxy {
    server;
    api;
    tools = [];
    logFile = null;
    constructor() {
        this.server = new McpServer({
            name: 'vnc-proxy',
            version: '1.0.0',
        });
        this.api = axios.create({
            baseURL: VNC_CLIENT_URL,
            headers: VNC_CLIENT_TOKEN ? { Authorization: `Bearer ${VNC_CLIENT_TOKEN}` } : {},
            timeout: 10000,
        });
        // Error handling for the server (accessing the underlying low-level server)
        this.server.server.onerror = (error) => console.error('[MCP Error]', error);
        process.on('SIGINT', async () => {
            await this.server.close();
            process.exit(0);
        });
    }
    setupLogging() {
        const logDir = '/tmp/mcp-proxy-logs';
        try {
            if (!fs.existsSync(logDir)) {
                fs.mkdirSync(logDir, { recursive: true });
            }
            const now = new Date();
            const pad = (n) => n.toString().padStart(2, '0');
            const yyyymmdd = `${now.getFullYear()}${pad(now.getMonth() + 1)}${pad(now.getDate())}`;
            const hhiiss = `${pad(now.getHours())}${pad(now.getMinutes())}${pad(now.getSeconds())}`;
            // Random alphanumeric string 8-16 characters
            const randomLength = Math.floor(Math.random() * 9) + 8;
            const chars = 'abcdefghijklmnopqrstuvwxyz0123456789';
            let random = '';
            for (let i = 0; i < randomLength; i++) {
                random += chars.charAt(Math.floor(Math.random() * chars.length));
            }
            const fileName = `${yyyymmdd}-${hhiiss}-${random}.log`;
            this.logFile = path.join(logDir, fileName);
            this.writeLog(`--- Session Started ---`);
            this.writeLog(`VNC_CLIENT_URL: ${VNC_CLIENT_URL}`);
        }
        catch (error) {
            console.error('Failed to setup logging:', error);
        }
    }
    writeLog(message) {
        if (!this.logFile)
            return;
        const timestamp = new Date().toISOString();
        try {
            fs.appendFileSync(this.logFile, `[${timestamp}] ${message}\n`);
        }
        catch (error) {
            console.error('Failed to write to log file:', error);
        }
    }
    async run() {
        this.setupLogging();
        this.writeLog(`Fetching tools from: ${VNC_CLIENT_URL}/tools`);
        try {
            const response = await this.api.get('/tools');
            this.tools = response.data;
            this.writeLog(`Successfully loaded ${this.tools.length} tools: ${JSON.stringify(this.tools.map((t) => t.name))}`);
        }
        catch (error) {
            this.writeLog(`Error fetching tools: ${error.message}`);
            process.exit(1);
        }
        // Register tools dynamically based on what was fetched from the VNC client
        this.tools.forEach((tool) => {
            this.server.registerTool(tool.name, {
                description: tool.description,
                // Since we're a proxy, we use a catch-all schema to pass arguments through
                // the VNC client will perform the actual validation.
                inputSchema: z.any(),
            }, async (args) => {
                this.writeLog(`[OpenClaw -> Proxy] Tool: ${tool.name}, Args: ${JSON.stringify(args)}`);
                try {
                    const endpoint = `/${tool.name}`;
                    this.writeLog(`[Proxy -> API] Request: POST ${endpoint}, Data: ${JSON.stringify(args)}`);
                    const response = await this.api.post(endpoint, args);
                    // Log response (sanitize image data for logs)
                    let logData = { ...response.data };
                    if (logData.image && typeof logData.image === 'string') {
                        logData.image = `[IMAGE DATA: ${logData.image.length} bytes truncated]`;
                    }
                    this.writeLog(`[API -> Proxy] Response Status: ${response.status}, Data: ${JSON.stringify(logData)}`);
                    // Handle special content types like images
                    if (tool.name === 'screenshot' && response.data.image) {
                        return {
                            content: [
                                {
                                    type: 'image',
                                    data: response.data.image,
                                    mimeType: 'image/jpeg',
                                },
                            ],
                        };
                    }
                    // Default to text output for general tools
                    return {
                        content: [
                            {
                                type: 'text',
                                text: JSON.stringify(response.data, null, 2),
                            },
                        ],
                    };
                }
                catch (error) {
                    let errorMessage = error.message;
                    if (error.response?.data?.error) {
                        errorMessage = error.response.data.error;
                    }
                    this.writeLog(`[API -> Proxy] ERROR Tool ${tool.name}: ${errorMessage}`);
                    if (error.response) {
                        this.writeLog(`[API -> Proxy] ERROR Details: Status ${error.response.status}, Data ${JSON.stringify(error.response.data)}`);
                    }
                    return {
                        isError: true,
                        content: [
                            {
                                type: 'text',
                                text: `Error calling tool ${tool.name}: ${errorMessage}`,
                            },
                        ],
                    };
                }
            });
        });
        const transport = new StdioServerTransport();
        await this.server.connect(transport);
        console.error('VNC MCP Proxy running on stdio');
    }
}
const proxy = new VncMcpProxy();
proxy.run().catch((error) => {
    console.error('Fatal error running proxy:', error);
    process.exit(1);
});

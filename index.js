import { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { StdioServerTransport } from '@modelcontextprotocol/sdk/server/stdio.js';
import { z } from 'zod';
import axios from 'axios';
import dotenv from 'dotenv';
dotenv.config();
const VNC_CLIENT_URL = process.env.VNC_CLIENT_URL || 'http://localhost:3000';
const VNC_CLIENT_TOKEN = process.env.VNC_CLIENT_TOKEN;
class VncMcpProxy {
    server;
    api;
    tools = [];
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
    async run() {
        console.error('Connecting to VNC Client at:', VNC_CLIENT_URL);
        try {
            const response = await this.api.get('/tools');
            this.tools = response.data;
            console.error(`Successfully loaded ${this.tools.length} tools from VNC Client.`);
        }
        catch (error) {
            console.error('Failed to fetch tools from VNC client. Make sure it is running.');
            console.error('Error:', error.message);
            process.exit(1);
        }
        // Register tools dynamically based on what was fetched from the VNC client
        this.tools.forEach((tool) => {
            this.server.registerTool(tool.name, {
                description: tool.description,
                // Since we're a proxy, we use a catch-all schema to pass arguments through
                // the VNC client will perform the actual validation.
                inputSchema: (tool.inputSchema || z.any()),
            }, async (args) => {
                try {
                    const endpoint = `/${tool.name}`;
                    const response = await this.api.post(endpoint, args);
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

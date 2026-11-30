# VoiceCollect Webhook

Minimal Node.js webhook server for the VoiceCollect AI collections platform.

Handles inbound voice calls from Vonage by returning an NCCO (Nexmo Call Control Object) and logs call events. Built as the foundation for AI-powered soft-to-aggressive accounts receivable and debt collection agents.

## Features

- Vonage Voice Answer URL endpoint (`/webhooks/answer`)
- Vonage Event URL endpoint (`/webhooks/event`)
- Ready for Railway (or any Node.js host)
- Designed to expand into full AI agent conversations with FDCPA/Reg F compliance guardrails

## Quick Start

```bash
npm install
npm start

# Sprint Command 1.9.3 (Android version code 19)

- Fix Thiã's `tools[0].type must be one of [function, mcp]` error when sending an image or following up while an image is still in the conversation context. Groq's Qwen vision model now receives only supported tools; GPT-OSS text-only chats keep optional web research. The system prompt matches the tools available to that reply.
- No changes to the database, Supabase setup, folder links, or on-device data. Use the same hosted site address to retain the browser's folder permission. The 1.9.2 SQL migration remains the current one.

## Tested

- Offline request tests use a mock Groq server that rejects unsupported tool types. Image requests keep the image and function tools without a failed request or retry. Text-only requests still include browser search when requested.
- The prompt test confirms Thiã is not asked to use browser search when that tool is unavailable. GitHub production build, live Groq, and the phone update still need testing.

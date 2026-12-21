# Krikbuzz Live integration

The Vite app runs entirely in demo mode by default. `src/demo.ts` contains the sample match data and `src/services.ts` is the transport layer for the planned FastAPI API. Configuring the URLs does not switch the match views to production data; only the admin preview's health check calls the configured API today.

```dotenv
VITE_API_BASE_URL=https://api.example.com
VITE_WS_URL=wss://api.example.com/ws
```

These URLs are public client configuration. Do not put private keys or privileged tokens in `VITE_` variables.

- Replace `src/demo.ts` at the view-model boundary with validated API responses. Seed ball-by-ball state from REST, then resume WebSocket delivery using the last acknowledged cursor and deduplicate updates by delivery ID. Show an unavailable state rather than substituting demo statistics in a production match.
- Connect Supabase Auth or the FastAPI auth adapter to the login, signup and reset flows. Protected REST requests accept a Supabase access token. The backend must verify the token, assign roles outside user-editable metadata, and enforce permissions on each protected action.
- Keep simulation, prediction locking/scoring, chat rate limits and moderation, and AI grounding on the backend. The admin preview does not perform simulator actions, and the demo chat and assistant do not call external AI services.

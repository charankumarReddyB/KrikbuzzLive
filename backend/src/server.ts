import { createApp } from './app.js'
import { loadConfig } from './config.js'
import { createSupabaseAuthService } from './supabase.js'

const config = loadConfig()
const authService = createSupabaseAuthService(config)
const app = createApp({ authService })

app.listen(config.port, () => {
  console.log(`Krikbuzz Live server listening on port ${config.port}`)
})

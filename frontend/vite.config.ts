import react from '@vitejs/plugin-react'
import tailwindcss from '@tailwindcss/vite'
import { defineConfig } from 'vite'

// https://vite.dev/config/
export default defineConfig({
  plugins: [react(), tailwindcss()],
  server: {
    port: 5173,
    // Allow the temporary preview tunnel hostname (trycloudflare.com assigns
    // random subdomains; the dev server blocks unknown Host headers otherwise).
    allowedHosts: true,
    // Dev proxy keeps calls same-origin; the backend also sends CORS headers,
    // so a production build can point VITE_API_URL at the backend directly.
    proxy: { '/api': 'http://localhost:4000' },
  },
})

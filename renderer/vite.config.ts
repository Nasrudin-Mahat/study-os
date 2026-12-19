import { defineConfig, type Plugin } from 'vite'
import react from '@vitejs/plugin-react'

/**
 * Adds a Content-Security-Policy to the PACKAGED build only.
 *
 * It can't live in index.html: the dev server needs 'unsafe-eval' for hot
 * reload, so a static meta tag would either break HMR or be so loose it
 * protects nothing. Injecting at build time gives the shipped app a strict
 * policy while dev stays untouched — which is also why Electron's CSP warning
 * only ever appears in dev.
 *
 * The allowances are deliberate:
 *  - 'unsafe-inline' for styles only: React inline styles and the Fluent icon
 *    package both emit them. Scripts get no such exemption.
 *  - localhost:4310 in connect/img/media: the local backend serves the API,
 *    and <img>/<audio> load screenshots and recordings straight from it.
 */
function packagedCsp(): Plugin {
  const policy = [
    "default-src 'self'",
    "script-src 'self'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: http://localhost:4310",
    "media-src 'self' blob: http://localhost:4310",
    "connect-src 'self' http://localhost:4310",
    "font-src 'self' data:",
    "object-src 'none'",
    "frame-src 'none'",
    "base-uri 'self'",
    "form-action 'none'",
  ].join('; ')

  return {
    name: 'study-os-packaged-csp',
    apply: 'build',
    transformIndexHtml(html) {
      return html.replace(
        '<head>',
        `<head>\n    <meta http-equiv="Content-Security-Policy" content="${policy}" />`,
      )
    },
  }
}

// https://vite.dev/config/
export default defineConfig({
  base: './',
  plugins: [react(), packagedCsp()],
})

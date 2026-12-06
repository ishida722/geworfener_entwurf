import { cloudflare } from "@cloudflare/vite-plugin";
import tailwindcss from "@tailwindcss/vite";
import react from "@vitejs/plugin-react";
import { defineConfig } from "vite";

// Worker(API)と SPA を同じ開発サーバーで動かす
export default defineConfig({
  plugins: [react(), tailwindcss(), cloudflare()],
  // tailscale serve / Cloudflare Tunnel 経由のアクセス(外部ホスト名)を許可する
  server: { allowedHosts: [".ts.net", ".chu-fuzimura.com"] },
});

import { defineWebTestConfig } from '@c3/web-util/vite';
import tailwindcss from '@tailwindcss/vite';

export default defineWebTestConfig({ plugins: [tailwindcss()], optimizeDeps: ['@sentry/react'] });

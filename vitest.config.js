import { defineConfig } from 'vitest/config'
export default defineConfig({
  test: {
    include: ['frontend/tests/**/*.test.js'],
    coverage: {
      provider: 'v8',
      reporter: ['text', 'html'],
      include: ['frontend/js/**/*.js'],
      reportsDirectory: './coverage'
    }
  }
})

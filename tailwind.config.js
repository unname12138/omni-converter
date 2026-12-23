/** @type {import('tailwindcss').Config} */
module.exports = {
  darkMode: 'class',
  content: [
    './src/renderer/index.html',
    './src/renderer/**/*.{js,ts,jsx,tsx}'
  ],
  theme: {
    extend: {
      fontFamily: {
        sans: [
          '"Microsoft YaHei UI"',
          '"PingFang SC"',
          '"Segoe UI"',
          'system-ui',
          '-apple-system',
          'sans-serif'
        ],
        mono: [
          '"Cascadia Code"',
          '"JetBrains Mono"',
          'Consolas',
          'monospace'
        ]
      }
    }
  },
  plugins: []
}

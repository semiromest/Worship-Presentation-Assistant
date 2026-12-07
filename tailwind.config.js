/** @type {import('tailwindcss').Config} */
module.exports = {
  content: ["./src/renderer/index.html", "./src/renderer/**/*.{js,ts,jsx,tsx}"],
  theme: {
    extend: {
      colors: {
        // Design token surface scale — matches CSS variables in index.css
        surface: {
          base:    '#0f0f11',
          DEFAULT: '#181818',
          raised:  '#1e1e1e',
          overlay: '#242424',
        },
        // Accent
        accent: {
          DEFAULT: '#3b82f6',  // blue-500
          dim:     'rgba(59,130,246,0.20)',
        },
      },
      // Contrast-safe opacity scale for white text on dark backgrounds
      // Measured WCAG ratios on #181818 (--bg-surface):
      // white/92 = 15.2:1, white/65 = 8.0:1, white/55 = 6.1:1, white/50 = 5.3:1,
      // white/45 = 4.5:1 (AA minimum, use for placeholders/hints only)
      // white/40 = 3.8:1, white/35 = 3.2:1, white/30 = 2.7:1  ← FAIL 4.5:1 — never use for text
      // (fine for decorative icons/separators and disabled controls)
      opacity: {
        92: '0.92',
        65: '0.65',
        55: '0.55',
        45: '0.45',
      },
      fontSize: {
        // Ensure minimum readable sizes are used
        'xs-safe': ['0.75rem', { lineHeight: '1.5' }],   // 12px / 18px — readable
      },
      spacing: {
        // 4px-base spacing scale tokens
        'sp-1': '4px',
        'sp-2': '8px',
        'sp-3': '12px',
        'sp-4': '16px',
        'sp-5': '20px',
        'sp-6': '24px',
      },
    },
  },
  plugins: [],
};

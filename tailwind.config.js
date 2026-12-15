const color = (name) => 'rgb(var(' + name + ') / <alpha-value>)';

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: color('--bg-base'),
        s1: color('--surface-1'),
        s2: color('--surface-2'),
        s3: color('--surface-3'),
        fg: color('--fg'),
        muted: color('--muted'),
        faint: color('--faint'),
        line: color('--line'),
        hairline: color('--hairline'),
        accent: color('--accent'),
        danger: color('--danger'),
        success: color('--success')
      },
      fontFamily: {
        serif: ['Noto Serif SC', 'Noto Serif CJK SC', 'Songti SC', 'STSong', 'Source Han Serif SC', 'Georgia', 'serif'],
        sans: ['-apple-system', 'BlinkMacSystemFont', 'PingFang SC', 'Noto Sans CJK SC', 'MiSans', 'HarmonyOS Sans SC', 'system-ui', 'sans-serif']
      },
      fontSize: {
        display: ['2.0625rem', { lineHeight: '1.28', fontWeight: '400' }],
        title: ['1.4375rem', { lineHeight: '1.36', fontWeight: '600' }],
        headline: ['1rem', { lineHeight: '1.4', fontWeight: '600' }],
        body: ['0.9375rem', { lineHeight: '1.56' }],
        callout: ['0.9375rem', { lineHeight: '1.47' }],
        subhead: ['0.8125rem', { lineHeight: '1.38', fontWeight: '500' }],
        caption: ['0.75rem', { lineHeight: '1.35' }]
      },
      borderRadius: { sm: '10px', md: '18px', lg: '22px', xl: '28px' }
    }
  },
  plugins: []
};

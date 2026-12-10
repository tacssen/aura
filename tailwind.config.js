const color = (name) => 'rgb(var(' + name + ') / <alpha-value>)';

export default {
  darkMode: 'class',
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        canvas: color('--bg-base'), s1: color('--surface-1'), s2: color('--surface-2'),
        s3: color('--surface-3'), fg: color('--fg'), line: color('--line'),
        accent: color('--accent'), danger: color('--danger'), success: color('--success')
      },
      fontSize: {
        display: ['1.75rem', { lineHeight: '1.29', letterSpacing: '-0.025em', fontWeight: '600' }],
        title: ['1.25rem', { lineHeight: '1.4', fontWeight: '600' }],
        headline: ['1.0625rem', { lineHeight: '1.42', fontWeight: '600' }],
        body: ['1rem', { lineHeight: '1.6875' }],
        callout: ['0.9375rem', { lineHeight: '1.47' }],
        subhead: ['0.8125rem', { lineHeight: '1.38', fontWeight: '500' }],
        caption: ['0.75rem', { lineHeight: '1.33', letterSpacing: '0.01em' }]
      },
      borderRadius: { sm: '12px', md: '16px', lg: '20px', xl: '28px' }
    }
  },
  plugins: []
};

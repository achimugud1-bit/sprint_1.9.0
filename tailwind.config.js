/** @type {import('tailwindcss').Config} */
export default {
  content: ['./index.html', './src/**/*.{ts,tsx}'],
  theme: {
    extend: {
      colors: {
        ink: '#171310',
        paper: '#f3ead9',
        shopify: '#9ecb5a',
        amber: '#ffb454',
      },
    },
  },
  plugins: [],
};

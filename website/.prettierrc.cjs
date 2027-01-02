module.exports = {
  ...require('../.prettierrc.cjs'),
  plugins: ['prettier-plugin-astro'],
  overrides: [{ files: '*.astro', options: { parser: 'astro' } }],
};

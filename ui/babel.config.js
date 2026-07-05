module.exports = (api) => {
  api.cache(() => process.env.NODE_ENV === 'test');
  return {
    presets: ['babel-preset-expo'],
  };
};

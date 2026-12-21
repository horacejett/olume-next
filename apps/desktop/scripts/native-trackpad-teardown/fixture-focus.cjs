// 复用上游 native-trackpad.verify 的无界面输入模拟。只替代焦点与可见性。
const fixtureProxy = (target, overrides) =>
  new Proxy(target, {
    get(object, key) {
      if (key in overrides) return overrides[key];
      const value = Reflect.get(object, key);
      return typeof value === 'function' ? value.bind(object) : value;
    },
  });

module.exports = (contents, win) => ({
  inputContents: fixtureProxy(contents, { isFocused: () => true }),
  inputWindow: fixtureProxy(win, { isFocused: () => true, isVisible: () => true }),
});

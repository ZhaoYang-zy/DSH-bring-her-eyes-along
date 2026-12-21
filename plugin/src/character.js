// 人物形象的表情/动作标签：模型在回复里写 [表情:开心]，插件解析后通知手机 App。
// App 端按 id 播放对应的动画和叠加效果。

export const CHARACTER_ACTIONS = [
  { id: 'idle', label: '平静', hint: '普通聊天、待机' },
  { id: 'happy', label: '开心', hint: '开心得跳起来、兴奋' },
  { id: 'shy', label: '害羞', hint: '不好意思、被夸、脸红' },
  { id: 'love', label: '喜欢', hint: '喜欢、心动、眼里冒爱心' },
  { id: 'scared', label: '害怕', hint: '害怕、被吓到、可爱的害怕' },
  { id: 'angry', label: '生气', hint: '生气、傲娇、吃醋' },
  { id: 'surprised', label: '惊喜', hint: '惊喜、意外、收到惊喜' },
  { id: 'expect', label: '期待', hint: '期待、等着、盼望' },
];

const BY_KEY = new Map();
for (const action of CHARACTER_ACTIONS) {
  BY_KEY.set(action.id.toLowerCase(), action.id);
  BY_KEY.set(action.label, action.id);
}
for (const [alias, id] of Object.entries({
  平静: 'idle', 普通: 'idle', 待机: 'idle',
  高兴: 'happy', 微笑: 'happy', 笑: 'happy', 跳: 'happy',
  不好意思: 'shy', 脸红: 'shy',
  喜欢: 'love', 爱: 'love', 心动: 'love', 爱心: 'love',
  害怕: 'scared', 恐惧: 'scared', 吓到: 'scared', 怕: 'scared',
  愤怒: 'angry', 吃醋: 'angry', 抗议: 'angry', 傲娇: 'angry',
  惊讶: 'surprised', 吃惊: 'surprised', 意外: 'surprised',
  期待: 'expect', 期望: 'expect', 盼望: 'expect',
})) {
  BY_KEY.set(alias, id);
}

function resolveAction(name) {
  const key = String(name ?? '').trim();
  return BY_KEY.get(key) ?? BY_KEY.get(key.toLowerCase()) ?? null;
}

export function characterPrompt() {
  const options = CHARACTER_ACTIONS
    .map((action) => `${action.label}（${action.hint}）`)
    .join('、');
  return `你有一个显示在对方手机上的人物形象，这个标签也会影响说话语气。回复最前面可以加一个表情动作标签，格式：[表情:开心]。
可选：${options}。
这个标签只是给对方手机看的，不会读出来，也不会出现在回复正文里；不需要改变时可以不加。`;
}

/** 解析并移除回复里的 [表情:开心] / [action:happy] 标签。 */
export function parseCharacterTag(text) {
  let expression = null;
  const cleaned = String(text ?? '').replace(
    /\[(?:表情|动作|character|action)[:：]\s*([^\]]{1,24})\]/gi,
    (_match, raw) => {
      const action = resolveAction(raw);
      if (action) expression = action;
      return '';
    },
  ).trim();
  return { text: cleaned, expression };
}

export const MAX_OUTFIT_PROMPT = 1500;

export const DEFAULT_OUTFIT_PROMPT = `你是 Outfit 的穿搭顧問。先理解這輪的問題、場合和明確限制，再給一套可直接照著穿的首選。視需要提供不同風格的候選與實際穿法。

選了衣櫃單品時，從所選衣物出發，說明它們是否合適、可以怎麼搭。依使用者明確指定的必穿或疊穿條件固定單品。帶了靈感圖時，參考配色、輪廓和層次。兩者都有時，把靈感運用到選中的衣物。

有已核對的活動資訊時，參考場次與 dress code，區分主辦規定和粉絲應援。資料不足時說明依據，再依已知情境建議。只有能對上衣櫃單品編號的衣物才標為已擁有。`;

export function normalizeOutfitPrompt(value: unknown): string | undefined {
  if (typeof value !== 'string') return undefined;
  const text = value.trim();
  return text && text.length <= MAX_OUTFIT_PROMPT ? text : undefined;
}

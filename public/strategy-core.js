// 策略核心模块：这里只计算数据，不创建图表、不读取 DOM、不依赖浏览器。

// 默认参数集中在这里，调用者可以通过 config 覆盖任意字段。
export const DEFAULT_CONFIG = {
  // 均线级别：主操作级别。修改 primary 会同步影响主级别均线结构和常规买点。
  // 例如 primary: 150 表示使用 SMA150 对应的结构级别。
  periods: { primary: 150, secondary: 30 },
  // periods.secondary：次级别均线周期。只有特殊行情才启用该级别规则。
  //
  // pivot.primaryRadius：主级别前高/前低左右各需要观察的 K 线数量。
  // 数值越大，结构点越少、确认越慢，但过滤短期噪音的能力越强。
  // 数值越小，结构点越多、确认越快，但容易产生较多短期波动点。
  // pivot.secondaryRadius：次级别前高/前低的左右观察窗口，默认比主级别小。
  // pivot.minGap：相邻不同类型结构点的最小 K 线间隔；0 表示不额外限制。
  pivot: { primaryRadius: 7, secondaryRadius: 3, minGap: 0 },
  // secondary.minMaDistance：价格距离 SMA150 的最小比例。
  // 0.10 表示价格距离 SMA150 达到 10% 才允许进入次级别规则。
  // 调小会更容易启用 30 级别，调大会减少 30 级别信号。
  // secondary.minStructureRange：最近 30 前高与前低的最小结构区间比例。
  // 0.05 表示前高前低价差至少达到当前价格的 5%。
  // 调小会把较窄的波动也当成次级别，调大会只保留明显波段。
  secondary: { minMaDistance: 0.10, minStructureRange: 0.05 },
  // nPattern.minLowDifference：两个低点至少达到该比例差异，才认为低点真正抬高/降低。
  // nPattern.useNPattern：是否启用斜 N 形态买点。
  // nPattern.useLowerLowNStop30：新低 N 始终允许买入；该开关只决定是否使用 30 级别止损。
  // false：新低 N 买入后使用主级别止损；true：新低 N 买入后使用 30 级别止损。
  nPattern: { minLowDifference: 0.00, useNPattern: true, useLowerLowNStop30: false, maxSecondaryStopGap: 0.08 },
  // breakout.previousCloseMustNotCross：是否要求上一根收盘价还没有越过突破位。
  // true：只识别第一次收盘突破，避免同一段趋势重复生成信号。
  // false：允许每根满足收盘条件的 K 线都被识别为突破候选。
  // breakout.strongBodyRatio：突破柱实体占整根 K 线范围的比例，达到该值视为大阳/大阴突破，可直接确认。
  // breakout.strongMoveRatio：突破柱相对上一根收盘的涨跌幅达到该值时，即使涨停锁板，也视为强突破。
  // breakout.followThroughBars：非大实体突破需要观察的后续 K 线数量。
  // breakout.smallBodyRatio：后续 K 线实体小于该比例时视为小柱子。
  // breakout.followThroughMinGain：后续确认期间至少要有一根收盘价相对突破收盘价达到的涨幅。
  breakout: { previousCloseMustNotCross: true, strongBodyRatio: 0.65, strongMoveRatio: 0.05, followThroughBars: 3, smallBodyRatio: 0.35, followThroughMinGain: 0.005 },
  // stop.useConfirmedLow：是否使用已经确认的前低作为止损依据。
  // 当前核心默认使用已确认结构点；保留此字段方便后续扩展未确认低点方案。
  // stop.trailOnlyUp：是否只允许动态止损上移。
  // true：止损不会因为后续出现更低前低而下移，适合保护已有利润。
  // false：允许止损跟随最新前低上下变化。
  // stop.secondaryBreakoutConfirmations：30 级别止损需要连续多少根收盘确认跌破前低。
  // 默认 2 次；150 级别仍然只需要 1 次收盘跌破确认。
  stop: { useConfirmedLow: true, trailOnlyUp: true, secondaryBreakoutConfirmations: 2 },
  // highlight.recentDays：突破信号距离当前时间多少天内用于自选股红点提示。
  highlight: { recentDays: 2 },
};

// 合并嵌套配置，避免每次调用都必须传完整配置。
export function mergeConfig(config = {}) {
  // config 只需传需要修改的字段，例如 { secondary: { minMaDistance: 0.08 } }。
  // 没有传入的字段继续使用 DEFAULT_CONFIG，便于逐项试验参数。
  // 先展开顶层配置，保留 DEFAULT_CONFIG 中没有被覆盖的字段。
  return {
    // 复制默认配置，防止修改调用者传入的对象。
    ...DEFAULT_CONFIG,
    // 用调用者的顶层字段覆盖默认字段。
    ...config,
    // 单独合并周期配置，避免传 { periods: { primary: 100 } } 时丢失 secondary。
    periods: { ...DEFAULT_CONFIG.periods, ...(config.periods || {}) },
    // 单独合并结构点配置。
    pivot: { ...DEFAULT_CONFIG.pivot, ...(config.pivot || {}) },
    // 单独合并 30 级别启用条件。
    secondary: { ...DEFAULT_CONFIG.secondary, ...(config.secondary || {}) },
    nPattern: { ...DEFAULT_CONFIG.nPattern, ...(config.nPattern || {}) },
    // 单独合并突破确认配置。
    breakout: { ...DEFAULT_CONFIG.breakout, ...(config.breakout || {}) },
    // 单独合并止损配置。
    stop: { ...DEFAULT_CONFIG.stop, ...(config.stop || {}) },
    highlight: { ...DEFAULT_CONFIG.highlight, ...(config.highlight || {}) },
  };
}

// 计算简单移动平均线；返回值带有原始 K 线 index，便于和价格对齐。
export function calculateSma(data, period) {
  // 保存当前滚动窗口的收盘价总和，避免每根 K 线重新累加 period 根数据。
  let sum = 0;
  // 按时间顺序遍历所有 K 线，并只输出已经形成完整均线的点。
  return data.reduce((result, item, index) => {
    // 把当前 K 线收盘价加入窗口。
    sum += item.close;
    // 窗口超过 period 时，移除最早的一根收盘价。
    if (index >= period) sum -= data[index - period].close;
    // 第 period 根 K 线之前没有完整均线，不能生成 SMA 值。
    if (index >= period - 1) result.push({ index, time: item.time, value: sum / period });
    // 把当前均线结果传给下一次 reduce。
    return result;
  }, []);
}

// 计算价格相对均线的百分比距离；均线尚未形成的时间返回 null。
export function calculateDeviation(data, average, period) {
  // 对齐价格数组和均线数组，均线数组从 period - 1 位置开始有效。
  return data.map((item, index) => {
    // 找到当前 K 线对应的均线点。
    const line = average[index - period + 1];
    // 均线不存在时返回 null，明确表示“没有依据”，而不是返回一个假偏离度。
    return { index, time: item.time, value: line ? (item.close - line.value) / line.value : null };
  });
}

// 根据均线周期取得结构确认半径；也可以直接传 radius 覆盖默认值。
function getPivotRadius(period, config) {
  // 主级别使用较大的确认窗口，次级别使用较小的确认窗口。
  return period === config.periods.primary ? config.pivot.primaryRadius : config.pivot.secondaryRadius;
}

// 在一段均线级别上计算前高和前低；影线最高/最低价也属于结构极值。
export function calculatePivots(data, period = 150, options = {}) {
  // 合并默认参数和本次调用的自定义参数。
  const config = mergeConfig(options.config);
  // 显式 radius 优先，否则根据 30/150 级别选择默认半径。
  const radius = options.radius ?? getPivotRadius(period, config);
  // 控制相邻结构点的最小间隔。
  const minGap = options.minGap ?? config.pivot.minGap;
  // raw 保存尚未去重和交替筛选的候选点。
  const raw = [];
  // 两侧各取 radius 根 K 线，中间 K 线才有资格成为结构点。
  for (let index = radius; index < data.length - radius; index += 1) {
    // 当前待判断的 K 线。
    const candle = data[index];
    // 当前 K 线左侧观察窗口。
    const left = data.slice(index - radius, index);
    // 当前 K 线右侧观察窗口；这也是结构确认所需的未来 K 线。
    const right = data.slice(index + 1, index + radius + 1);
    // 左右窗口最高价都不超过当前最高价，则当前最高价是候选前高。
    if (left.every((item) => item.high <= candle.high) && right.every((item) => item.high <= candle.high)) raw.push({ index, confirmedIndex: index + radius, time: candle.time, value: candle.high, type: 'high', period });
    // 左右窗口最低价都不低于当前最低价，则当前最低价是候选前低。
    if (left.every((item) => item.low >= candle.low) && right.every((item) => item.low >= candle.low)) raw.push({ index, confirmedIndex: index + radius, time: candle.time, value: candle.low, type: 'low', period });
  }
  // selected 保存最终交替排列的结构点。
  const selected = [];
  // 按结构点发生时间排序，确保后续判断是时间顺序。
  raw.sort((a, b) => a.index - b.index).forEach((point) => {
    // 取已经保留的最后一个结构点。
    const previous = selected.at(-1);
    // 第一个点直接保留。
    if (!previous) return selected.push(point);
    // 同类型连续出现时，只保留更极端的那个点。
    if (point.type === previous.type) {
      // 前高取更高价格，前低取更低价格。
      const moreExtreme = point.type === 'high' ? point.value >= previous.value : point.value <= previous.value;
      // 新点更极端时替换旧点。
      if (moreExtreme) selected[selected.length - 1] = point;
    // 不同类型的点必须满足最小间隔才保留。
    } else if (point.index - previous.index >= minGap) selected.push(point);
  });
  // 返回可被交易逻辑和绘图逻辑共同使用的结构点。
  return selected;
}

/**
 * 获取当前 K 线之前最近一个已经确认的前高。
 *
 * 计算规则：
 * 1. 使用 period 对应级别的结构点。
 * 2. 只允许 confirmedIndex < index 的点参与，避免使用未来数据。
 * 3. 返回最近确认的前高；没有可用前高时返回 null。
 *
 * @param {Array<Object>} data 30 分钟 K 线数组。
 * @param {number} index 当前 K 线在 data 中的下标。
 * @param {number} period 结构级别，默认 150；传 30 表示 30 级别。
 * @param {Object} options 可选配置，例如 { radius: 3 } 或 { config }。
 * @returns {Object|null} 前高结构点，包含 index、confirmedIndex、time、value、type、period。
 */
export function getPreHighPoint(data, index, period = 150, options = {}) {
  return calculatePivots(data, period, options)
    .filter((point) => point.type === 'high' && point.confirmedIndex < index)
    .at(-1) || null;
}

/**
 * 获取当前 K 线之前最近一个已经确认的前低。
 *
 * 计算规则：
 * 1. 使用 period 对应级别的结构点。
 * 2. 只允许 confirmedIndex < index 的点参与，避免使用未来数据。
 * 3. K 线下影线的最低价同样可以成为前低。
 * 4. 没有可用前低时返回 null。
 *
 * @param {Array<Object>} data 30 分钟 K 线数组。
 * @param {number} index 当前 K 线在 data 中的下标。
 * @param {number} period 结构级别，默认 150；传 30 表示 30 级别。
 * @param {Object} options 可选配置，例如 { radius: 3 } 或 { config }。
 * @returns {Object|null} 前低结构点，包含 index、confirmedIndex、time、value、type、period。
 */
export function getPreLowPoint(data, index, period = 150, options = {}) {
  return calculatePivots(data, period, options)
    .filter((point) => point.type === 'low' && point.confirmedIndex < index)
    .at(-1) || null;
}

// 计算价格到某个价格水平的绝对百分比距离。
export function calculateDistance(price, level) {
  // 缺少价格水平或水平为 0 时无法计算百分比距离。
  return level === undefined || level === null || level === 0 ? null : Math.abs(price - level) / Math.abs(level);
}

// 计算当前价格到最近前高和前低的距离，结果可直接用于规则判断。
export function calculateDistanceToLevels(price, levels = {}) {
  // 分别计算当前价格到前高和前低的距离，同时保留原始价位方便展示。
  return { toHigh: calculateDistance(price, levels.high), toLow: calculateDistance(price, levels.low), toHighValue: levels.high ?? null, toLowValue: levels.low ?? null };
}

/**
 * 检查当前价格是否已经远离某个前高或前低。
 *
 * 距离使用绝对百分比计算：
 *     abs(price - point) / abs(point)
 * 当计算结果大于等于 threshold 时，isFar 为 true。
 * point 可以传结构点对象，也可以直接传价格数字。
 * 这个函数只计算距离，不判断当前价格位于前高上方还是前低下方。
 *
 * @param {number} price 当前价格，通常传当前 K 线 close。
 * @param {Object|number|null} point 前高/前低结构点，或结构点价格。
 * @param {number} threshold 远离阈值，默认 0.05，即 5%。
 * @returns {{isFar: boolean, distance: number|null, threshold: number, point: number|null}} 距离判断结果。
 */
export function checkIsFarFromPrePoint(price, point, threshold = 0.05) {
  const pointValue = typeof point === 'object' ? point?.value : point;
  const distance = calculateDistance(price, pointValue);
  return { isFar: distance !== null && distance >= threshold, distance, threshold, point: pointValue ?? null };
}

/**
 * 检查当前 K 线收盘价是否远离 SMA150。
 *
 * 距离使用绝对百分比计算：
 *     abs(candle.close - sma150) / abs(sma150)
 * 当距离大于等于 threshold 时，isFar 为 true。
 * movingLine 可以传单根均线对象、均线数值，或均线数组加 index。
 * SMA150 尚未形成时 movingLine 没有 value，此函数返回 isFar=false。
 * 缺失均线不能被当成“远离均线”。
 *
 * @param {Object|number} candle 当前 K 线对象，或直接传当前价格。
 * @param {Object|number|Array<Object>|null} movingLine SMA150 均线对象、数值或均线数组。
 * @param {number} threshold 远离阈值，默认 0.10，即 10%。
 * @param {number} index movingLine 为数组时使用的数组下标。
 * @returns {{isFar: boolean, distance: number|null, threshold: number, price: number|null, movingLine: number|null}} 均线距离判断结果。
 */
export function checkIsFarAwayMoviingLine150(candle, movingLine, threshold = 0.10, index = 0) {
  const movingValue = typeof movingLine === 'number' ? movingLine : movingLine?.value ?? movingLine?.[index]?.value;
  const price = typeof candle === 'number' ? candle : candle?.close;
  const distance = calculateDistance(price, movingValue);
  return { isFar: distance !== null && distance >= threshold, distance, threshold, price: price ?? null, movingLine: movingValue ?? null };
}

/**
 * 找出连续远离 SMA150 的 K 线区域。
 *
 * 区域从第一根超过 threshold 的 K 线开始，直到价格重新回到阈值以内结束。
 * 均线尚未形成的时间不会进入区域，避免把缺失 SMA150 当成远离均线。
 * 返回的 startIndex/endIndex 可直接交给绘图层转换为白色调试框。
 *
 * @param {Array<Object>} data K 线数组。
 * @param {Array<Object>} movingLine calculateSma(data, 150) 的结果。
 * @param {number} threshold 远离 SMA150 的比例，默认 10%。
 * @param {number} period 均线周期，默认 150。
 * @returns {Array<Object>} 连续远离区域数组。
 */
export function calculateFarMovingLineRegions(data, movingLine, threshold = 0.10, period = 150) {
  const regions = [];
  let startIndex = -1;
  data.forEach((candle, index) => {
    const average = movingLine[index - period + 1];
    const isFar = Boolean(average && Math.abs(candle.close - average.value) / Math.abs(average.value) >= threshold);
    if (isFar && startIndex < 0) startIndex = index;
    if ((!isFar || index === data.length - 1) && startIndex >= 0) {
      const endIndex = isFar ? index : index - 1;
      regions.push({ startIndex, endIndex, startTime: data[startIndex].time, endTime: data[endIndex].time, direction: data[startIndex].close >= movingLine[startIndex - period + 1]?.value ? 'above' : 'below' });
      startIndex = -1;
    }
  });
  return regions;
}

// 判断是否满足“远离 SMA150 且远离前高/前低”的 30 级别条件。
export function isSecondaryLevel({ price, ma150, high, low }, options = {}) {
  // 合并 30 级别启用条件。
  const config = mergeConfig(options.config);
  // 计算价格与 SMA150 的距离。
  const maDistance = calculateDistance(price, ma150);
  // 计算价格与最近前高、前低的距离。
  const distances = calculateDistanceToLevels(price, { high, low });
  // 用前高和前低的价差衡量当前结构区间是否足够大。
  const structureRange = high !== undefined && low !== undefined ? Math.abs(high - low) / Math.abs(price) : 0;
  // 同时满足均线距离和结构区间距离，才启用次级别规则。
  return { enabled: maDistance !== null && maDistance >= config.secondary.minMaDistance && structureRange >= config.secondary.minStructureRange, maDistance, structureRange, ...distances };
}

/**
 * 公共收盘突破判断，30 级别和 150 级别买卖共用。
 *
 * direction='up'：当前收盘高于前高，上一根收盘没有站上前高。
 * direction='down'：当前收盘低于前低，上一根收盘没有跌破前低。
 * 只看收盘价，盘中影线穿越不会触发突破。
 *
 * @param {Array<Object>} data K 线数组。
 * @param {number} index 当前突破 K 线下标。
 * @param {Object|number} point 前高或前低结构点，也可以直接传价格。
 * @param {'up'|'down'} direction 突破方向。
 * @param {Object} options.previousCloseMustNotCross 是否要求上一根未突破，默认 true。
 * @returns {boolean} 当前 K 线是否完成收盘突破。
 */
export function checkBreakout(data, index, point, direction, options = {}) {
  const candle = data[index];
  const previousCandle = data[index - 1];
  const level = typeof point === 'object' ? point?.value : point;
  if (!candle || level === undefined || level === null) return false;
  const previousMustNotCross = options.previousCloseMustNotCross !== false;
  if (direction === 'up') return candle.close > level && (!previousMustNotCross || !previousCandle || previousCandle.close <= level);
  if (direction === 'down') return candle.close < level && (!previousMustNotCross || !previousCandle || previousCandle.close >= level);
  return false;
}

/**
 * 判断突破区间是否有效。
 *
 * 突破不是只看一根 K 线：大实体突破可以立即确认，普通突破则需要
 * 观察后续几根 K 线是否继续站稳并向突破方向延续。这样可以过滤掉
 * “突破后马上回落、连续小柱横盘”的假突破。
 *
 * @param {Array<Object>} data K 线数组。
 * @param {number} index 初始突破柱下标。
 * @param {Object|number} point 被突破的前高或前低。
 * @param {'up'|'down'} direction 突破方向。
 * @param {Object} options 可覆盖 breakout 配置。
 * @returns {{valid:boolean, breakoutIndex:number, confirmationIndex:number|null, quality:string, reason:string}}
 */
export function checkBreakoutZone(data, index, point, direction, options = {}) {
  const config = mergeConfig(options.config);
  const breakout = { ...DEFAULT_CONFIG.breakout, ...(config.breakout || {}), ...options };
  if (!checkBreakout(data, index, point, direction, breakout)) return { valid: false, breakoutIndex: index, confirmationIndex: null, quality: 'none', reason: '突破柱收盘未越过结构点' };
  const candle = data[index];
  const level = typeof point === 'object' ? point.value : point;
  const range = Math.max(candle.high - candle.low, Math.abs(candle.close) * 0.001);
  const bodyRatio = Math.abs(candle.close - candle.open) / range;
  const strong = direction === 'up' ? candle.close > candle.open : candle.close < candle.open;
  const previousClose = data[index - 1]?.close;
  const moveRatio = previousClose ? (direction === 'up' ? (candle.close - previousClose) / Math.abs(previousClose) : (previousClose - candle.close) / Math.abs(previousClose)) : 0;
  if ((strong && bodyRatio >= breakout.strongBodyRatio) || moveRatio >= breakout.strongMoveRatio) return { valid: true, breakoutIndex: index, confirmationIndex: index, quality: moveRatio >= breakout.strongMoveRatio ? 'strong-move' : 'strong', reason: moveRatio >= breakout.strongMoveRatio ? '大幅跳升/涨停锁板，直接确认' : '大实体突破，直接确认' };
  const end = Math.min(data.length - 1, index + breakout.followThroughBars);
  const follow = data.slice(index + 1, end + 1);
  if (follow.length < breakout.followThroughBars) return { valid: false, breakoutIndex: index, confirmationIndex: null, quality: 'pending', reason: '后续 K 线不足，等待确认' };
  const continued = follow.some((next) => {
    const closeGain = direction === 'up' ? (next.close - candle.close) / Math.abs(candle.close) : (candle.close - next.close) / Math.abs(candle.close);
    const holdsLevel = direction === 'up' ? next.close > level : next.close < level;
    return holdsLevel && closeGain >= breakout.followThroughMinGain;
  });
  const smallBars = follow.filter((next) => {
    const nextRange = Math.max(next.high - next.low, Math.abs(next.close) * 0.001);
    return Math.abs(next.close - next.open) / nextRange <= breakout.smallBodyRatio;
  }).length;
  const valid = continued && smallBars < follow.length;
  return { valid, breakoutIndex: index, confirmationIndex: valid ? end : null, quality: valid ? 'follow-through' : 'failed', reason: valid ? '后续走势站稳并延续' : '突破后小柱横盘或回落' };
}

// 向上突破前高的语义化包装方法，供买入逻辑直接调用。
export function isHighBreakout(data, index, high, options = {}) {
  return checkBreakout(data, index, high, 'up', options);
}

// 向下突破前低的语义化包装方法，供主动卖出和止损逻辑直接调用。
export function isLowBreakout(data, index, low, options = {}) {
  return checkBreakout(data, index, low, 'down', options);
}

/**
 * 校验三个结构点是否组成完整 N 形态。
 *
 * 三点必须按时间顺序排列：
 *     low1（第 1 点） -> high（第 2 点） -> low2（第 3 点） -> 突破 K 线。
 * 三个点还必须在当前突破 K 线之前已经确认，卖出后也可以用 afterIndex
 * 限制三个点全部重新形成，避免沿用卖出前的旧结构。
 *
 * @param {Object|null} high N 形态中间的前高。
 * @param {Object|null} low1 N 形态第一个前低。
 * @param {Object|null} low2 N 形态第二个前低。
 * @param {number} breakoutIndex 突破 K 线下标。
 * @param {number} afterIndex 可选，要求三个结构点都晚于该位置。
 * @returns {boolean} 是否为完整且没有前视的三点 N。
 */
export function isValidNPattern(high, low1, low2, breakoutIndex, afterIndex = -1) {
  if (!high || !low1 || !low2) return false;
  const ordered = low1.index < high.index && high.index < low2.index && low2.index < breakoutIndex;
  const confirmed = high.confirmedIndex < breakoutIndex && low1.confirmedIndex < breakoutIndex && low2.confirmedIndex < breakoutIndex;
  const formedAfterExit = low1.index > afterIndex && high.index > afterIndex && low2.index > afterIndex;
  return ordered && confirmed && formedAfterExit;
}

// 计算某根 K 线可用的买入信号；只负责前高突破，不负责持仓管理。
export function calculateBuySignal(data, index, level, options = {}) {
  // 合并突破参数，允许调用者关闭“上一根未突破”的限制。
  const config = mergeConfig(options.config);
  // 取当前 K 线和上一根 K 线。
  const candle = data[index];
  const previous = data[index - 1];
  // 前高不存在或当前收盘没有有效站上前高时，不生成买点。
  if (!level || !isHighBreakout(data, index, level, config.breakout)) return null;
  const zone = checkBreakoutZone(data, index, level, 'up', { config });
  if (!zone.valid) return null;
  // 返回纯数据对象，绘图层可以根据 type 和 time 自行画文字或标记。
  return { type: 'buy', direction: 'buy', index: zone.confirmationIndex, breakoutIndex: index, time: data[zone.confirmationIndex].time, source: `SMA${level.period}`, period: level.period, neckline: level.value, pattern: options.pattern || '前高突破', breakoutQuality: zone.quality, breakoutReason: zone.reason };
}

// 计算某根 K 线可用的卖出信号；只负责前低跌破，不负责动态止损。
export function calculateSellSignal(data, index, level, options = {}) {
  // 合并突破参数，保证买卖突破使用相同的确认规则。
  const config = mergeConfig(options.config);
  // 取当前 K 线和上一根 K 线。
  const candle = data[index];
  const previous = data[index - 1];
  // 前低不存在或当前收盘没有有效跌破前低时，不生成卖点。
  if (!level || !isLowBreakout(data, index, level, config.breakout)) return null;
  // 返回主动卖出信号，不代表动态止损卖出。
  return { type: 'sell', direction: 'sell', index, time: candle.time, source: `SMA${level.period}`, period: level.period, neckline: level.value, pattern: options.pattern || '前低突破' };
}

/**
 * 识别斜 N 形态买点，并根据两个低点的关系选择止损级别。
 *
 * 抬高低点 N：
 *     low1 < low2，随后收盘突破 high。
 *     默认使用主级别前低止损；远离 SMA150 时改用 30 级别前低。
 *
 * 新低 N：
 *     low2 < low1，随后仍然收盘突破 high。
 *     由于波动更大，直接使用 30 级别前低止损。
 *
 * @param {Array<Object>} data K 线数组。
 * @param {number} index 当前突破 K 线下标。
 * @param {Object|null} high 突破前高。
 * @param {Object|null} low1 较早的前低。
 * @param {Object|null} low2 最近的前低。
 * @param {Object} options 包含 ma150、config 和 secondaryPivots。
 * @returns {Object|null} N 形态买入结果。
 */
export function calculateNPatternBuy(data, index, high, low1, low2, options = {}) {
  const config = mergeConfig(options.config);
  if (!config.nPattern.useNPattern || !high || !low1 || !low2) return null;
  if (!isValidNPattern(high, low1, low2, index, options.afterIndex ?? -1)) return null;
  if (!isHighBreakout(data, index, high, config.breakout)) return null;
  // N 形态的前高突破同样必须经过突破区间确认。
  const zone = checkBreakoutZone(data, index, high, 'up', { config });
  if (!zone.valid) return null;
  const lowDifference = (low2.value - low1.value) / Math.abs(low1.value);
  const raisedLow = lowDifference >= config.nPattern.minLowDifference;
  // 新低 N 也是有效买入形态，只要它收盘突破 N 的前高就继续生成买点。
  const maDistance = calculateDistance(data[index].close, options.ma150);
  const farFrom150 = maDistance !== null && maDistance >= config.secondary.minMaDistance;
  // 标准抬高低点 N：远离 SMA150 才切换 30 止损；新低 N：由顶部开关决定是否切换 30 止损。
  const stopPeriod = raisedLow ? (farFrom150 ? config.periods.secondary : config.periods.primary) : (config.nPattern.useLowerLowNStop30 ? config.periods.secondary : config.periods.primary);
  const stopPoint = stopPeriod === config.periods.secondary ? (options.secondaryStop || low2) : (options.primaryStop || low2);
  const primaryStop = options.primaryStop?.value;
  const secondaryStop = options.secondaryStop?.value;
  const stopGap = primaryStop && secondaryStop ? Math.abs(secondaryStop - primaryStop) / Math.abs(primaryStop) : null;
  const secondaryStopFarFromPrimary = stopGap !== null && stopGap >= config.nPattern.maxSecondaryStopGap;
  return {
    type: 'buy',
    direction: 'buy',
    index: zone.confirmationIndex,
    breakoutIndex: index,
    time: data[zone.confirmationIndex].time,
    // source/period 表示突破结构级别，stopPeriod 单独表示止损级别。
    source: `SMA${high.period}`,
    period: high.period,
    pattern: raisedLow ? '斜N抬高低点突破' : '斜N新低突破',
    neckline: high.value,
    high,
    low1,
    low2,
    lowDifference,
    farFrom150,
    stopGap,
    secondaryStopFarFromPrimary,
    nPatternValid: true,
    breakoutQuality: zone.quality,
    breakoutReason: zone.reason,
    stopPeriod,
    initialStop: stopPoint?.value ?? data[index].low,
  };
}

// 为一根买入信号选择初始止损前低；止损级别由调用者显式传入。
export function calculateInitialStop(data, index, stopPeriod, options = {}) {
  // 获取买入时刻之前已经确认的止损级别结构点。
  const pivots = options.pivots || calculatePivots(data, stopPeriod, options);
  // 使用最近一个已确认前低；没有前低时退化为买入 K 线最低价。
  return pivots.filter((point) => point.type === 'low' && point.confirmedIndex < index).at(-1)?.value ?? data[index].low;
}

// 根据买入后的已确认前低计算当前止损位；只允许止损上移。
export function calculateStopLevel(data, entryIndex, currentIndex, initialStop, stopPeriod, options = {}) {
  // 读取止损是否只允许上移的配置。
  const config = mergeConfig(options.config);
  // 找出买入后已经确认、且确认时间已经到达当前 K 线的前低。
  const pivots = options.pivots || calculatePivots(data, stopPeriod, options);
  const lows = pivots.filter((point) => point.type === 'low' && point.confirmedIndex > entryIndex && point.confirmedIndex <= currentIndex);
  // 最新确认前低作为当前候选止损。
  const latest = lows.at(-1)?.value;
  // 默认只上移止损，不能因为后续出现更低前低而放宽风险。
  return config.stop.trailOnlyUp ? Math.max(initialStop, latest ?? initialStop) : (latest ?? initialStop);
}

// 生成买卖信号：常规使用 150 前高买入，特殊 30 级别增加前低卖出。
export function calculateSignals(data, sma150, options = {}) {
  // 合并所有策略参数，后续每个规则都使用同一份配置。
  const config = mergeConfig(options.config);
  // 读取主级别和次级别周期。
  const primary = config.periods.primary;
  const secondary = config.periods.secondary;
  // 计算主级别结构点。
  const primaryPivots = calculatePivots(data, primary, { config });
  // 计算次级别结构点。
  const secondaryPivots = calculatePivots(data, secondary, { config });
  // 预先按确认时间建立结构点索引，避免每根 K 线都 filter 整个 pivots 数组。
  const latestConfirmed = (pivots, type, index) => {
    let result = null;
    for (const point of pivots) {
      if (point.type === type && point.confirmedIndex < index) result = point;
      if (point.confirmedIndex >= index) break;
    }
    return result;
  };
  // 只用于给最近信号增加展示字段，不参与买卖判断。
  // 红点表示信号距当前真实时间仍在提示窗口内，不以历史数据末尾作为“现在”。
  const recentSince = Math.floor(Date.now() / 1000) - config.highlight.recentDays * 86400;
  // 保存所有买入和主动卖出信号。
  const signals = [];
  // 从第二根 K 线开始检查，避免访问不存在的上一根 K 线。
  for (let index = 1; index < data.length; index += 1) {
    // 主级别使用当前结构段最近确认的前高。
    // 不能取历史最高点，否则较早的阻力会阻挡后续新的结构段突破。
    const high150 = latestConfirmed(primaryPivots, 'high', index);
    // 取当前时刻以前已经确认的次级别前高。
    const high30 = latestConfirmed(secondaryPivots, 'high', index);
    // 取当前时刻以前已经确认的次级别前低。
    const low30 = latestConfirmed(secondaryPivots, 'low', index);
    // 将 SMA150 数组下标对齐到当前 K 线；均线未形成时结果为 undefined。
    const ma150 = sma150[index - primary + 1]?.value;
    // 判断当前是否满足“远离 SMA150 + 结构区间足够宽”的次级别条件。
    const secondaryState = isSecondaryLevel({ price: data[index].close, ma150, high: high30?.value, low: low30?.value }, { config });
    // 主级别规则：150 前高收盘突破产生买点。
    const primaryBuy = calculateBuySignal(data, index, high150, { config });
    // 取当前突破之前最近的两个主级别前低，用于判断斜 N 的低点是抬高还是降低。
    const confirmedLows150 = primaryPivots.filter((point) => point.type === 'low' && point.confirmedIndex < index);
    const low1 = confirmedLows150.at(-2);
    const low2 = confirmedLows150.at(-1);
    // 取最近 30 级别前低，作为波动较大或远离 SMA150 时的止损候选。
    const secondaryStop = low30;
    // 斜 N 是独立的特殊买点：它仍然要求收盘突破前高，但止损级别由两个低点关系决定。
    const nBuy = calculateNPatternBuy(data, index, high150, low1, low2, { config, ma150, primaryStop: low2, secondaryStop });
    // 如果同一根 K 线同时满足斜 N 和普通前高突破，优先使用信息更完整的斜 N 结果。
    if (nBuy) signals.push({ ...nBuy, recent: data[index].time >= recentSince });
    else if (primaryBuy) signals.push({ ...primaryBuy, recent: data[index].time >= recentSince, stopPeriod: primary, initialStop: calculateInitialStop(data, index, primary, { config }) });
    // 未满足次级别条件时，不检查 30 级别主动买卖。
    if (secondaryState.enabled) {
      // 次级别前高突破产生 30 级别买点。
      const secondaryBuy = calculateBuySignal(data, index, high30, { config, pattern: '次级别前高突破' });
      // 次级别前低跌破产生主动卖点。
      const secondarySell = calculateSellSignal(data, index, low30, { config, pattern: '次级别前低突破' });
      // 次级别买点的初始止损使用最近 30 前低。
      if (secondaryBuy) signals.push({ ...secondaryBuy, recent: data[index].time >= recentSince, stopPeriod: secondary, initialStop: low30?.value ?? data[index].low });
      // 主动卖点不需要初始止损字段；rebuildN 标记卖出后需等待新 N（K 均专属）。
      if (secondarySell) signals.push({ ...secondarySell, recent: data[index].time >= recentSince, rebuildN: true });
    }
  }
  // 同一根 K 线、同一方向、同一级别只保留一条信号，并按时间排序。
  return [...new Map(signals.map((signal) => [`${signal.index}-${signal.type}-${signal.source}`, signal])).values()].sort((a, b) => a.index - b.index);
}

// 兼容旧调用名称；新代码建议使用 calculateSignals。
export function calculateBreakthroughs(data, sma150, options = {}) {
  // 保留旧函数名，避免现有网页和回测入口立即失效。
  return calculateSignals(data, sma150, options);
}

// ---------------- 策略注册表：可插拔的多策略体系 ----------------
// 每个策略只负责"生成信号"，回测执行（runStrategy）与全部下游展示通用。
// 新增策略三步：写 generateSignals → 注册到 STRATEGIES → 前端/扫描即可切换。

// 均线穿越策略：收盘上穿均线买入、下穿卖出；信号对平仓，无动态止损。
// 默认在周线上用 SMA30（即"30 周均线"），maPeriod 可调。
export function generateMaCrossSignals(data, options = {}) {
  const period = Number(options.maPeriod) || 30;
  const average = calculateSma(data, period);
  if (!average.length) return [];
  const signals = [];
  for (let index = 1; index < data.length; index += 1) {
    const line = average[index - period + 1];
    const prevLine = average[index - 1 - period + 1];
    if (!line || !prevLine) continue;
    const prevAbove = data[index - 1].close > prevLine.value;
    const nowAbove = data[index].close > line.value;
    if (!prevAbove && nowAbove) signals.push({ type: 'buy', index, time: data[index].time, source: `SMA${period}`, period, pattern: `上穿SMA${period}`, neckline: line.value, noStop: true });
    else if (prevAbove && !nowAbove) signals.push({ type: 'sell', index, time: data[index].time, source: `SMA${period}`, period, pattern: `下穿SMA${period}`, neckline: line.value });
  }
  return signals;
}

export const STRATEGIES = {
  junxian: {
    id: 'junxian',
    name: 'K均转折',
    description: '前高突破 + 斜N形态 + 动态前低止损（30 分钟 K 线）',
    timeframe: '30m',
    // 观察范围（天）直接对应 K 线窗口。
    adjustDays: (days) => days,
    // 最少 K 线数：SMA150 + 结构确认需要。
    minBars: 350,
    useStop: true,
    generateSignals(data, options) {
      return calculateSignals(data, calculateSma(data, 150), options);
    },
  },
  maCross: {
    id: 'maCross',
    name: '均线穿越',
    description: '收盘上穿均线买入、下穿卖出（默认周线 SMA30，可调 maPeriod）',
    timeframe: 'week',
    // 周线策略：观察天数 × 7 得日线拉取范围（180 天 → 约 26 周），至少 90 周。
    adjustDays: (days) => Math.max(days * 7, 630),
    minBars: 45,
    useStop: false,
    generateSignals(data, options) {
      return generateMaCrossSignals(data, options);
    },
  },
};

export function getStrategy(id) {
  return STRATEGIES[id] || STRATEGIES.junxian;
}

// 运行交易状态机：普通卖出由动态止损负责，特殊 30 前低突破可主动卖出。
export function runStrategy(data, signals, initialCash = 1, options = {}) {
  const trades = [];
  let cash = initialCash;
  let position = null;
  let equityPeak = initialCash;
  let maxDrawdown = 0;
  // 记录 30 级别止损连续收盘跌破的次数。
  let secondaryStopBreakCount = 0;
  // 卖出后必须等待新的三点 N 结构，不能重新使用卖出前的旧前高信号。
  let mustBuildNewN = false;
  // 记录最近一次卖出 K 线，作为新 N 结构的起算点。
  let lastExitIndex = -1;
  // 结构点在每根 K 线上不会变化，提前计算并复用，避免止损跟踪反复扫描完整行情。
  const pivotCache = {};
  const getCachedPivots = (period) => pivotCache[period] ||= calculatePivots(data, period, options);
  for (let index = 0; index < data.length; index += 1) {
    const candle = data[index];
    const signalsAtIndex = signals.filter((signal) => signal.index === index);
    if (position && !position.noStop) {
      // 只使用当前 K 线之前已经确认的前低，不能使用当前 K 线刚确认的结构点。
      const stopBeforeCandle = calculateStopLevel(data, position.entryIndex, index - 1, position.stop, position.stopPeriod, { ...options, pivots: getCachedPivots(position.stopPeriod) });
      // 动态止损必须是当前收盘价向下突破已存在的前低，影线触碰不卖出。
      const brokeStop = isLowBreakout(data, index, stopBeforeCandle, { previousCloseMustNotCross: true });
      const requiredStopBreaks = position.stopPeriod === 30 ? mergeConfig(options.config).stop.secondaryBreakoutConfirmations : 1;
      if (brokeStop) secondaryStopBreakCount += 1;
      else secondaryStopBreakCount = 0;
      if (brokeStop && secondaryStopBreakCount >= requiredStopBreaks) {
        const exit = candle.close;
        cash = position.shares * exit;
        trades.push({ type: 'sell', index, time: candle.time, price: exit, stopPeriod: position.stopPeriod, reason: `${position.stopPeriod}突破前低`, profit: cash - position.invested, returnPct: (cash / position.invested - 1) * 100 });
        position = null;
        secondaryStopBreakCount = 0;
        mustBuildNewN = true;
        lastExitIndex = index;
      } else {
        // 当前 K 线没有跌破止损时，才允许把已经确认的更高前低上移为新止损。
        position.stop = calculateStopLevel(data, position.entryIndex, index, position.stop, position.stopPeriod, { ...options, pivots: getCachedPivots(position.stopPeriod) });
      }
    }
    const activeSell = signalsAtIndex.find((signal) => signal.type === 'sell');
    if (position && activeSell) {
      const exit = candle.close;
      cash = position.shares * exit;
      trades.push({ type: 'sell', index, time: candle.time, price: exit, stopPeriod: activeSell.period ?? null, reason: activeSell.pattern || activeSell.reason || '信号卖出', profit: cash - position.invested, returnPct: (cash / position.invested - 1) * 100 });
      position = null;
      secondaryStopBreakCount = 0;
      // 卖出后等待新的完整 N 结构只适用于 K 均策略；均线穿越等信号对策略直接允许下一次买入。
      mustBuildNewN = activeSell.rebuildN === true;
      lastExitIndex = index;
    }
    // 卖出后只接受完整新 N：前高、前低1、前低2 都必须形成于上次卖出之后。
    const buy = signalsAtIndex.find((signal) => {
      if (signal.type !== 'buy') return false;
      if (!mustBuildNewN) return true;
      return signal.pattern?.startsWith('斜N')
        && signal.nPatternValid === true
        && signal.high?.index > lastExitIndex
        && signal.low1?.index > lastExitIndex
        && signal.low2?.index > lastExitIndex;
    });
    if (!position && buy) {
      // noStop（均线穿越等信号对策略）不启用动态止损；K 均信号沿用原止损结构。
      position = { entryIndex: index, shares: cash / candle.close, invested: cash, stop: buy.initialStop ?? 0, stopPeriod: buy.stopPeriod ?? null, noStop: buy.noStop === true || !buy.stopPeriod };
      secondaryStopBreakCount = 0;
      trades.push({ type: 'buy', index, time: candle.time, price: candle.close, source: buy.source, pattern: buy.pattern, stopPeriod: buy.stopPeriod ?? null, initialStop: buy.initialStop });
      // 新 N 已经完成，允许这笔交易正常持有。
      mustBuildNewN = false;
    }
    const equity = position ? position.shares * candle.close : cash;
    equityPeak = Math.max(equityPeak, equity);
    if (equityPeak > 0) maxDrawdown = Math.max(maxDrawdown, (equityPeak - equity) / equityPeak * 100);
  }
  if (position) {
    const last = data.at(-1);
    cash = position.shares * last.close;
    trades.push({ type: 'sell', index: data.length - 1, time: last.time, price: last.close, stopPeriod: position.stopPeriod, reason: '回测结束', profit: cash - position.invested, returnPct: (cash / position.invested - 1) * 100, forcedExit: true });
  }
  const sells = trades.filter((trade) => trade.type === 'sell');
  return { trades, final: cash, profit: cash - initialCash, returnPct: (cash / initialCash - 1) * 100, maxDrawdownPct: maxDrawdown, wins: sells.filter((trade) => trade.profit > 0).length, losses: sells.filter((trade) => trade.profit <= 0).length };
}

// 返回当前持仓的止损折线数据，绘图层只负责把 points 交给图表。
export function buildStopLine(data, strategy, options = {}) {
  const buyIndex = strategy.trades.findLastIndex((trade) => trade.type === 'buy');
  // 回测末尾的强制平仓只用于结算收益，不代表真实卖点或结束持仓。
  const sellIndex = strategy.trades.findLastIndex((trade) => trade.type === 'sell' && !trade.forcedExit);
  if (buyIndex < 0 || sellIndex > buyIndex) return { points: [], description: '当前空仓' };
  const buy = strategy.trades[buyIndex];
  let value = buy.initialStop;
  const points = [{ time: data[buy.index].time, value }];
  calculatePivots(data, buy.stopPeriod, options).filter((point) => point.type === 'low' && point.confirmedIndex > buy.index).forEach((point) => {
    value = Math.max(value, point.value);
    points.push({ time: point.time, value });
  });
  points.push({ time: data.at(-1).time, value });
  return { points, description: `突破买入 · SMA${buy.stopPeriod} 动态前低 ${value.toFixed(2)} · ${buy.stopPeriod}止损` };
}

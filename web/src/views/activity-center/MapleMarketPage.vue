<script setup lang="ts">
import type { MapleGoodDto, MapleShopDto } from '@/stores/maple-market'
import { NButton } from 'naive-ui/es/button'
import { NTab, NTabs } from 'naive-ui/es/tabs'
import { storeToRefs } from 'pinia'
import { computed, reactive, ref, watch } from 'vue'
import ActivityRulesDialog from '@/components/activity/ActivityRulesDialog.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useMapleMarketStore } from '@/stores/maple-market'

type MapleSection = 'stall' | 'shop' | 'records'

defineEmits<{ back: [] }>()

const store = useMapleMarketStore()
const { state, friendShops, scannedCount, purchaseLogs, logsLoaded, busy, scanning, error } = storeToRefs(store)
const { currentAccountId } = storeToRefs(useAccountStore())

const tab = ref<MapleSection>('stall')
const rulesOpen = ref(false)
const sellCount = ref(1)
const customFriendGid = ref('')
const exchangeCounts = reactive<Record<number, number>>({})

const disabled = computed(() => busy.value || scanning.value || !state.value?.active)

const period = computed(() => {
  const s = state.value
  if (!s)
    return null
  const format = (value: number) => value > 0
    ? new Date(value).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' })
    : '待定'
  const day = (ms: number) => {
    const date = new Date(ms)
    return new Date(date.getFullYear(), date.getMonth(), date.getDate()).getTime()
  }
  const days = s.endTime > 0 ? Math.round((day(s.endTime) - day(s.serverTime)) / 86_400_000) : 0
  let badge = `第 ${s.activityDay} 天`
  if (!s.active || (s.endTime > 0 && days < 0))
    badge = '已结束'
  else if (s.isSettling)
    badge = '结算期 · 铺子打烊'
  else if (days === 0)
    badge = '今天结束'
  else if (days > 0)
    badge = `第 ${s.activityDay} 天 · 剩 ${days} 天`
  return {
    text: `${format(s.startTime)} – ${format(s.endTime)}`,
    badge,
    ended: !s.active || badge === '已结束',
    settling: s.isSettling,
  }
})

const sections = computed(() => {
  const s = state.value
  const stallDot = !!(s?.daily.canClaimSeed || s?.daily.canShare)
  const shopDot = !!(s?.goods.some(g => g.exchangeable && g.limitTimes > 0))
  const recordsDot = !!s?.commission.canClaim
  return [
    { key: 'stall' as const, label: '蜜薯铺子', icon: 'i-carbon-store', dot: stallDot },
    { key: 'shop' as const, label: '福气兑换', icon: 'i-carbon-shopping-bag', dot: shopDot },
    { key: 'records' as const, label: '分红与记录', icon: 'i-carbon-receipt', dot: recordsDot },
  ]
})

const currentShop = computed(() => state.value?.shop || null)

const maxSellable = computed(() => {
  const s = state.value
  const shop = currentShop.value
  if (!s || !shop || !s.canTrade)
    return 0
  const bagCount = s.items.crop.count
  if (shop.isSelf)
    return bagCount
  if (!shop.canSell || shop.remainQuota <= 0)
    return 0
  return Math.min(bagCount, shop.remainQuota)
})

const estimatedCoinIncome = computed(() => {
  const s = state.value
  const shop = currentShop.value
  if (!s || !shop || sellCount.value <= 0)
    return 0
  const gold = shop.finalPrice * sellCount.value
  const rateBp = s.config.coinRateBp || 10000
  return Math.floor(gold * rateBp / 10000)
})

watch(maxSellable, (maxVal) => {
  if (maxVal <= 0)
    sellCount.value = 1
  else if (sellCount.value > maxVal)
    sellCount.value = maxVal
  else if (sellCount.value < 1)
    sellCount.value = 1
})

function getExchangeQty(good: MapleGoodDto) {
  const raw = exchangeCounts[good.id]
  return raw && raw >= 1 ? raw : 1
}

function maxExchangeQty(good: MapleGoodDto) {
  const coin = state.value?.items.coin.count || 0
  const byBalance = good.price > 0 ? Math.floor(coin / good.price) : 99
  const byLimit = good.remaining === null ? 99 : good.remaining
  return Math.max(1, Math.min(99, byBalance, byLimit))
}

function setExchangeQty(good: MapleGoodDto, value: number) {
  const clamped = Math.max(1, Math.min(maxExchangeQty(good), Math.floor(Number(value) || 1)))
  exchangeCounts[good.id] = clamped
}

function tierBadgeClass(tierIndex: number) {
  if (tierIndex >= 2)
    return 'is-ultra'
  if (tierIndex === 1)
    return 'is-high'
  return 'is-normal'
}

function formatTime(ms: number) {
  if (!ms || ms <= 0)
    return '-'
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

async function refreshCurrent() {
  const viewGid = currentShop.value && !currentShop.value.isSelf ? currentShop.value.targetGid : undefined
  await store.load({ viewShopGid: viewGid, includeLogs: tab.value === 'records' })
}

async function switchToSelfShop() {
  await store.load()
}

async function inspectFriendShop(gidInput?: string) {
  const gid = String(gidInput ?? customFriendGid.value).trim()
  if (!gid)
    return
  await store.operate('inspectShop', { targetGid: gid })
}

async function submitSell() {
  const shop = currentShop.value
  if (!shop || maxSellable.value <= 0)
    return
  const qty = Math.max(1, Math.min(maxSellable.value, Math.floor(Number(sellCount.value) || 1)))
  await store.operate('sell', {
    targetGid: shop.isSelf ? undefined : shop.targetGid,
    count: qty,
  })
}

async function submitExchange(good: MapleGoodDto) {
  const qty = getExchangeQty(good)
  if (await store.operate('exchange', { goodsId: good.id, count: qty }))
    exchangeCounts[good.id] = 1
}

function selectFriendShop(shop: MapleShopDto) {
  void inspectFriendShop(shop.targetGid)
}

watch(tab, (nextTab) => {
  if (nextTab === 'records' && !logsLoaded.value && state.value?.active)
    void store.operate('getPurchaseLogs')
})

watch(currentAccountId, () => {
  sellCount.value = 1
  customFriendGid.value = ''
  void store.load()
}, { immediate: true })
</script>

<template>
  <section class="maple">
    <header class="maple-head">
      <div class="maple-head__lead">
        <NButton quaternary circle title="返回活动列表" aria-label="返回活动列表" @click="$emit('back')">
          <template #icon>
            <span class="i-carbon-arrow-left" />
          </template>
        </NButton>
        <img src="/activity-assets/maple-market/icon.png" alt="" width="32" height="32" class="maple-head__icon">
        <div class="maple-head__text min-w-0">
          <h1>{{ state?.title || '以薯换福' }}</h1>
          <p v-if="period">
            <span class="i-carbon-calendar" aria-hidden="true" />{{ period.text }}
            <span class="maple-head__badge" :class="{ 'is-ended': period.ended, 'is-settling': period.settling }">
              {{ period.badge }}
            </span>
          </p>
        </div>
      </div>
      <div class="maple-head__actions">
        <NButton quaternary :disabled="!state" title="活动说明" aria-label="活动说明" @click="rulesOpen = true">
          <template #icon>
            <span class="i-carbon-information" />
          </template>
          <span class="maple-head__rules-label">活动说明</span>
        </NButton>
        <NButton quaternary circle :loading="busy" title="刷新活动" aria-label="刷新活动" @click="refreshCurrent">
          <template #icon>
            <span class="i-carbon-renew" />
          </template>
        </NButton>
      </div>
    </header>

    <!-- 物资概览栏 -->
    <div v-if="state" class="maple-wallet">
      <div class="maple-chip">
        <img v-if="state.items.coin.image" :src="state.items.coin.image" alt="" width="22" height="22">
        <span>{{ state.items.coin.name }}</span>
        <strong>{{ state.items.coin.count.toLocaleString('zh-CN') }}</strong>
      </div>
      <div class="maple-chip">
        <img v-if="state.items.crop.image" :src="state.items.crop.image" alt="" width="22" height="22">
        <span>可售{{ state.items.crop.name }}</span>
        <strong>{{ state.items.crop.count.toLocaleString('zh-CN') }}</strong>
        <small v-if="state.items.cropLockedCount > 0">（已锁 {{ state.items.cropLockedCount }}）</small>
      </div>
      <div class="maple-chip">
        <img v-if="state.items.seed.image" :src="state.items.seed.image" alt="" width="22" height="22">
        <span>{{ state.items.seed.name }}</span>
        <strong>{{ state.items.seed.count.toLocaleString('zh-CN') }}</strong>
      </div>
      <div v-if="state.commission.pendingCount > 0" class="maple-chip is-highlight">
        <span class="i-carbon-gift" aria-hidden="true" />
        <span>待领分红</span>
        <strong>{{ state.commission.pendingCoin.toLocaleString('zh-CN') }} 福气币</strong>
      </div>
    </div>

    <NTabs v-model:value="tab" type="line" class="maple-tabs" aria-label="以薯换福玩法">
      <NTab v-for="section in sections" :key="section.key" :name="section.key">
        <span class="maple-tab">
          <span :class="section.icon" aria-hidden="true" />
          {{ section.label }}
          <i v-if="section.dot" class="maple-tab__dot" aria-label="有可操作项" />
        </span>
      </NTab>
    </NTabs>

    <div class="maple-content">
      <p v-if="error" class="maple-error" role="alert">
        <span class="i-carbon-warning-alt" aria-hidden="true" />{{ error }}
      </p>

      <EmptyState v-if="!currentAccountId" title="请先选择账号" icon="i-carbon-user-avatar" />
      <EmptyState
        v-else-if="!state"
        :title="busy ? '正在读取以薯换福进度' : '暂未获取到活动数据'"
        :icon="busy ? 'i-svg-spinners-90-ring-with-bg' : 'i-carbon-store'"
      >
        <NButton v-if="!busy" secondary @click="refreshCurrent">
          重新读取
        </NButton>
      </EmptyState>

      <template v-else>
        <p v-if="!state.active" class="maple-notice">
          <span class="i-carbon-time" aria-hidden="true" />活动尚未开始或已经结束，当前仅展示历史快照
        </p>
        <div v-else-if="state.isSettling" class="maple-card maple-settle-banner">
          <div class="maple-settle-banner__main">
            <strong><span class="i-carbon-information" aria-hidden="true" /> 活动已进入结算期，蜜薯铺子已打烊</strong>
            <p>
              打烊期间停止领种、抬价与售卖，仍可前往「福气兑换」消耗福气币或领取未结算的铺子分红。
              <template v-if="state.settlement.settledCount > 0">
                系统已自动回收剩余蜜薯 <b>{{ state.settlement.settledCount }}</b> 个，折算福气币 <b>{{ state.settlement.settledCoin }}</b>。
              </template>
            </p>
          </div>
        </div>

        <!-- 页签 1：蜜薯铺子 -->
        <template v-if="tab === 'stall'">
          <!-- 每日福利快捷栏 -->
          <section class="maple-card maple-bar">
            <div class="maple-bar__info">
              <h2>每日铺子筹备</h2>
              <p>每日可免费领取 {{ state.config.baseSeedCount }} 颗红薯种子；首次分享铺子额外赠 {{ state.config.shareRewardCount }} 颗种子并随机抬高自家收购价。</p>
            </div>
            <div class="maple-bar__actions">
              <NButton
                :type="state.daily.canClaimSeed ? 'primary' : 'default'"
                :secondary="!state.daily.canClaimSeed"
                :disabled="disabled || !state.daily.canClaimSeed"
                @click="store.operate('claimSeed')"
              >
                {{ state.daily.seedClaimed ? '今日种子已领' : `领取种子 ×${state.config.baseSeedCount}` }}
              </NButton>
              <NButton
                :type="state.daily.canShare ? 'primary' : 'default'"
                :secondary="!state.daily.canShare"
                :disabled="disabled || !state.daily.canShare"
                @click="store.operate('share')"
              >
                {{ state.daily.shared ? '今日已分享抬价' : '每日分享抬价' }}
              </NButton>
            </div>
          </section>

          <!-- 当前铺子报价与售卖面板 -->
          <section v-if="currentShop" class="maple-card maple-stall">
            <div class="maple-stall__header">
              <div>
                <div class="maple-stall__title-row">
                  <h2>
                    {{ currentShop.isSelf ? '我的蜜薯铺子' : `${currentShop.owner?.name || `好友 #${currentShop.targetGid}`} 的铺子` }}
                  </h2>
                  <span class="maple-tier" :class="tierBadgeClass(currentShop.tierIndex)">
                    {{ currentShop.tierName }}
                  </span>
                </div>
                <p class="maple-stall__sub">
                  <template v-if="currentShop.isSelf">
                    自家铺子不限收购额度，按今日最终单价结算福气币
                  </template>
                  <template v-else>
                    GID {{ currentShop.targetGid }} · 今日剩余收购额度 <b>{{ currentShop.remainQuota }}</b> 个
                  </template>
                </p>
              </div>
              <NButton v-if="!currentShop.isSelf" size="small" secondary :disabled="busy" @click="switchToSelfShop">
                返回我的铺子
              </NButton>
            </div>

            <div class="maple-stall__metrics">
              <div class="maple-metric">
                <span>最终收购单价</span>
                <strong>{{ currentShop.finalPrice }} <small>福气币/个</small></strong>
              </div>
              <div class="maple-metric">
                <span>基础收购价</span>
                <b>{{ currentShop.basePrice }}</b>
              </div>
              <div class="maple-metric">
                <span>分享抬价加成</span>
                <b :class="{ 'is-boost': currentShop.boostValue > 0 }">+{{ currentShop.boostValue }}</b>
              </div>
            </div>

            <p v-if="!currentShop.isSelf && !currentShop.canSell" class="maple-friend-tip">
              <span class="i-carbon-locked" aria-hidden="true" />
              游戏服务端限制：向好友铺子高价售卖需先在 QQ/微信小程序内点击一次该好友的店铺分享卡片激活访问权限；激活后即可在此直接售卖。
            </p>

            <div v-if="state.canTrade" class="maple-sell-box">
              <div class="maple-sell-box__controls">
                <label class="maple-qty-label">
                  <span>售卖蜜薯数量</span>
                  <div class="maple-qty">
                    <button
                      type="button"
                      class="maple-qty__btn"
                      :disabled="disabled || sellCount <= 1"
                      @click="sellCount = Math.max(1, sellCount - 1)"
                    >
                      -
                    </button>
                    <input
                      v-model.number="sellCount"
                      type="number"
                      min="1"
                      :max="Math.max(1, maxSellable)"
                      :disabled="disabled || maxSellable <= 0"
                    >
                    <button
                      type="button"
                      class="maple-qty__btn"
                      :disabled="disabled || sellCount >= maxSellable"
                      @click="sellCount = Math.min(maxSellable, sellCount + 1)"
                    >
                      +
                    </button>
                    <NButton size="tiny" quaternary :disabled="disabled || maxSellable <= 0" @click="sellCount = maxSellable">
                      最大 ({{ maxSellable }})
                    </NButton>
                  </div>
                </label>
                <div class="maple-sell-box__estimate">
                  预计获得 <strong>{{ estimatedCoinIncome.toLocaleString('zh-CN') }}</strong> 福气币
                </div>
              </div>
              <NButton
                type="primary"
                :disabled="disabled || maxSellable <= 0 || (!currentShop.isSelf && !currentShop.canSell)"
                @click="submitSell"
              >
                {{ maxSellable <= 0 ? '暂无可售蜜薯' : `售出 ×${sellCount}` }}
              </NButton>
            </div>
          </section>

          <!-- 好友铺子比价 -->
          <section v-if="state.canTrade" class="maple-section">
            <div class="maple-section__head">
              <i />
              <h2>好友铺子比价</h2>
              <span v-if="scannedCount > 0">已扫描 {{ scannedCount }} 位好友，开放 {{ friendShops.length }} 家</span>
            </div>
            <div class="maple-card maple-scan-bar">
              <div class="maple-scan-bar__input">
                <input
                  v-model="customFriendGid"
                  type="text"
                  inputmode="numeric"
                  placeholder="输入好友 GID 定向查询铺子报价"
                  @keyup.enter="inspectFriendShop()"
                >
                <NButton secondary :disabled="disabled || !customFriendGid.trim()" @click="inspectFriendShop()">
                  查询铺子
                </NButton>
              </div>
              <NButton type="primary" secondary :loading="scanning" :disabled="disabled" @click="store.operate('scanFriendShops')">
                扫描好友报价
              </NButton>
            </div>

            <div v-if="friendShops.length" class="maple-grid">
              <article
                v-for="shop in friendShops"
                :key="shop.targetGid"
                class="maple-card maple-shop-item"
                :class="{ 'is-selected': currentShop?.targetGid === shop.targetGid }"
              >
                <div class="maple-shop-item__main">
                  <div class="maple-shop-item__top">
                    <strong>{{ shop.owner?.name || `好友 #${shop.targetGid}` }}</strong>
                    <span class="maple-tier" :class="tierBadgeClass(shop.tierIndex)">{{ shop.tierName }}</span>
                  </div>
                  <span>
                    单价 <b>{{ shop.finalPrice }}</b>（{{ shop.basePrice }}+{{ shop.boostValue }}） · 余量 {{ shop.remainQuota }}
                  </span>
                  <small :class="{ 'is-ok': shop.canSell }">
                    {{ shop.canSell ? '可直接售卖' : '需游戏内分享卡激活' }}
                  </small>
                </div>
                <NButton size="small" secondary :disabled="disabled" @click="selectFriendShop(shop)">
                  查看
                </NButton>
              </article>
            </div>
          </section>
        </template>

        <!-- 页签 2：福气兑换 -->
        <template v-else-if="tab === 'shop'">
          <div class="maple-grid is-goods">
            <article
              v-for="good in state.goods"
              :key="good.id"
              class="maple-card maple-good"
              :class="{ 'is-done': good.soldOut, 'is-locked': !good.unlocked }"
            >
              <div class="maple-good__top">
                <div class="maple-good__well">
                  <img
                    v-if="(good.item || good.rewards?.[0])?.image"
                    :src="(good.item || good.rewards?.[0])?.image"
                    :alt="good.name || good.item?.name"
                  >
                  <span v-else class="i-carbon-gift text-xl" />
                </div>
                <div class="maple-good__info">
                  <strong>
                    {{ good.name || good.item?.name || `商品 #${good.id}` }}
                    <span v-if="(good.item?.count || good.rewards?.[0]?.count || 0) > 1">
                      ×{{ good.item?.count || good.rewards?.[0]?.count }}
                    </span>
                  </strong>
                  <span>
                    单价 <b>{{ good.price.toLocaleString('zh-CN') }}</b> 福气币
                  </span>
                  <small v-if="!good.unlocked">活动第 {{ good.openDay }} 天解锁</small>
                  <small v-else-if="good.limitType === 1 && good.limitTimes > 0">
                    今日已兑 {{ good.purchasedDaily ?? good.usedCount ?? 0 }} / {{ good.limitTimes }}
                  </small>
                  <small v-else-if="good.limitTimes > 0">
                    累计已兑 {{ good.purchasedTotal ?? good.usedCount ?? 0 }} / {{ good.limitTimes }}
                  </small>
                  <small v-else>不限兑换次数</small>
                </div>
              </div>
              <div class="maple-good__foot">
                <div v-if="good.unlocked && !good.soldOut" class="maple-qty is-compact">
                  <button
                    type="button"
                    class="maple-qty__btn"
                    :disabled="disabled || getExchangeQty(good) <= 1"
                    @click="setExchangeQty(good, getExchangeQty(good) - 1)"
                  >
                    -
                  </button>
                  <input
                    :value="getExchangeQty(good)"
                    type="number"
                    min="1"
                    :max="maxExchangeQty(good)"
                    :disabled="disabled"
                    @change="setExchangeQty(good, Number(($event.target as HTMLInputElement).value))"
                  >
                  <button
                    type="button"
                    class="maple-qty__btn"
                    :disabled="disabled || getExchangeQty(good) >= maxExchangeQty(good)"
                    @click="setExchangeQty(good, getExchangeQty(good) + 1)"
                  >
                    +
                  </button>
                </div>
                <span v-else class="maple-good__tag">
                  {{ good.soldOut ? '已兑完' : `第 ${good.openDay} 天开放` }}
                </span>
                <NButton
                  v-if="good.unlocked && !good.soldOut"
                  size="small"
                  :type="good.affordable ? 'primary' : 'default'"
                  :secondary="!good.affordable"
                  :disabled="disabled || state.items.coin.count < good.price * getExchangeQty(good)"
                  @click="submitExchange(good)"
                >
                  {{ good.affordable ? '兑换' : '福气币不足' }}
                </NButton>
              </div>
            </article>
          </div>
        </template>

        <!-- 页签 3：分红与记录 -->
        <template v-else-if="tab === 'records'">
          <section class="maple-card maple-bar">
            <div class="maple-bar__info">
              <h2>铺子收购分红</h2>
              <p>
                好友在你的铺子售卖蜜薯时，你将额外获得成交额 {{ Math.round((state.config.commissionCoinRateBp || 200) / 100) }}% 的福气币分红。
                当前待领 <b>{{ state.commission.pendingCount }}</b> 笔，共 <b>{{ state.commission.pendingCoin }}</b> 福气币。
              </p>
            </div>
            <div class="maple-bar__actions">
              <NButton secondary :disabled="busy" @click="store.operate('getPurchaseLogs')">
                刷新记录
              </NButton>
              <NButton
                type="primary"
                :disabled="disabled || !state.commission.canClaim"
                @click="store.operate('claimCommission')"
              >
                {{ state.commission.canClaim ? '一键领取分红' : '暂无可领分红' }}
              </NButton>
            </div>
          </section>

          <section class="maple-section">
            <div class="maple-section__head">
              <i />
              <h2>来客售卖记录</h2>
              <span>{{ purchaseLogs.length }} 条记录</span>
            </div>
            <div v-if="purchaseLogs.length" class="maple-log-list">
              <div v-for="(row, idx) in purchaseLogs" :key="idx" class="maple-card maple-log-row">
                <div class="maple-log-row__who">
                  <strong>{{ row.sellerName || `农友 #${row.sellerGid}` }}</strong>
                  <span>Lv.{{ row.sellerLevel }} · {{ formatTime(row.sellTime) }}</span>
                </div>
                <div class="maple-log-row__nums">
                  <span>售出蜜薯 <b>×{{ row.soldCount }}</b></span>
                  <em v-if="row.commissionCoin > 0">分红 +{{ row.commissionCoin }} 福气币</em>
                </div>
              </div>
            </div>
            <EmptyState v-else title="暂无好友售卖记录" icon="i-carbon-receipt" />
          </section>
        </template>
      </template>
    </div>

    <ActivityRulesDialog :open="rulesOpen" title="以薯换福 · 活动说明" @close="rulesOpen = false">
      <div v-if="state?.rules.length" class="maple-rules">
        <p v-for="(line, index) in state.rules" :key="index">
          {{ line }}
        </p>
      </div>
      <p v-else class="maple-rules__empty">
        暂无活动说明
      </p>
    </ActivityRulesDialog>
  </section>
</template>

<style scoped>
.maple {
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding-bottom: 24px;
}

.maple h1,
.maple h2,
.maple h3,
.maple p {
  margin: 0;
}

.maple-head {
  display: flex;
  min-height: 44px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 16px;
}

.maple-head__lead {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
}

.maple-head__icon {
  flex: none;
  object-fit: contain;
}

.maple-head h1 {
  overflow: hidden;
  color: var(--ui-ink);
  font-size: 22px;
  font-weight: var(--fw-700);
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.maple-head p {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  color: var(--ui-muted);
  font-size: 12px;
  white-space: nowrap;
}

.maple-head__badge {
  margin-left: 4px;
  padding: 0 7px;
  border-radius: 999px;
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
  font-weight: var(--fw-600);
  line-height: 18px;
}

.maple-head__badge.is-settling {
  color: var(--ui-warning);
  background: var(--ui-warning-soft);
}

.maple-head__badge.is-ended {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}

.maple-head__actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
}

.maple-wallet {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.maple-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 5px 11px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  background: var(--ui-surface);
  font-size: 12px;
  color: var(--ui-muted);
  font-variant-numeric: tabular-nums;
}

.maple-chip strong {
  color: var(--ui-ink);
  font-size: 13px;
  font-weight: var(--fw-700);
}

.maple-chip small {
  color: var(--ui-subtle);
  font-size: 11px;
}

.maple-chip.is-highlight {
  border-color: color-mix(in srgb, var(--ui-primary) 45%, var(--ui-border));
  background: var(--ui-primary-soft);
  color: var(--ui-primary);
}

.maple-chip.is-highlight strong {
  color: var(--ui-primary);
}

.maple-tabs {
  margin-top: 8px;
}

.maple-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.maple-tab__dot {
  position: absolute;
  top: -1px;
  right: -9px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ui-danger);
}

.maple-content {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 14px;
  padding-top: 16px;
}

.maple-error,
.maple-notice,
.maple-friend-tip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--ui-radius-control);
  font-size: 13px;
  line-height: 1.5;
}

.maple-error {
  color: var(--ui-danger);
  background: var(--ui-danger-soft);
}

.maple-notice,
.maple-friend-tip {
  color: var(--ui-warning);
  background: var(--ui-warning-soft);
}

.maple-card {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
  box-shadow:
    inset 0 1px 0 var(--glass-highlight),
    var(--ui-shadow-sm);
}

.maple-settle-banner {
  padding: 14px 18px;
  border-color: color-mix(in srgb, var(--ui-warning) 45%, var(--ui-border));
}

.maple-settle-banner__main strong {
  display: flex;
  align-items: center;
  gap: 6px;
  color: var(--ui-ink);
  font-size: 14px;
}

.maple-settle-banner__main p {
  margin-top: 4px;
  color: var(--ui-muted);
  font-size: 13px;
  line-height: 1.6;
}

.maple-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
  padding: 16px 20px;
}

.maple-bar__info {
  flex: 1;
  min-width: min(100%, 260px);
}

.maple-bar__info h2 {
  color: var(--ui-ink);
  font-size: 15px;
  font-weight: var(--fw-650);
}

.maple-bar__info p {
  margin-top: 4px;
  color: var(--ui-muted);
  font-size: 13px;
  line-height: 1.55;
}

.maple-bar__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.maple-stall {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding: 18px 20px;
}

.maple-stall__header {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 10px;
}

.maple-stall__title-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.maple-stall__title-row h2 {
  color: var(--ui-ink);
  font-size: 16px;
  font-weight: var(--fw-700);
}

.maple-stall__sub {
  margin-top: 3px;
  color: var(--ui-muted);
  font-size: 12px;
}

.maple-tier {
  padding: 1px 8px;
  border-radius: 999px;
  font-size: 12px;
  font-weight: var(--fw-600);
  line-height: 18px;
}

.maple-tier.is-normal {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}

.maple-tier.is-high {
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
}

.maple-tier.is-ultra {
  color: #b45309;
  background: rgba(245, 158, 11, 0.16);
}

.maple-stall__metrics {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
}

.maple-metric {
  display: flex;
  flex-direction: column;
  gap: 3px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--ui-surface-soft);
  font-variant-numeric: tabular-nums;
}

.maple-metric span {
  color: var(--ui-muted);
  font-size: 12px;
}

.maple-metric strong {
  color: var(--ui-ink);
  font-size: 20px;
  font-weight: var(--fw-700);
}

.maple-metric strong small {
  font-size: 12px;
  font-weight: var(--fw-500);
  color: var(--ui-muted);
}

.maple-metric b {
  color: var(--ui-ink);
  font-size: 16px;
  font-weight: var(--fw-650);
}

.maple-metric b.is-boost {
  color: var(--ui-primary);
}

.maple-sell-box {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  justify-content: space-between;
  gap: 12px;
  padding-top: 12px;
  border-top: 1px solid var(--ui-border);
}

.maple-sell-box__controls {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 16px;
}

.maple-qty-label {
  display: flex;
  flex-direction: column;
  gap: 5px;
  font-size: 12px;
  color: var(--ui-muted);
}

.maple-qty {
  display: inline-flex;
  align-items: center;
  gap: 4px;
}

.maple-qty__btn {
  width: 28px;
  height: 30px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-strong);
  color: var(--ui-ink);
  font-size: 14px;
  cursor: pointer;
}

.maple-qty__btn:disabled {
  opacity: 0.45;
  cursor: not-allowed;
}

.maple-qty input {
  width: 68px;
  height: 30px;
  padding: 0 6px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-strong);
  color: var(--ui-ink);
  font-size: 13px;
  text-align: center;
  font-variant-numeric: tabular-nums;
}

.maple-qty.is-compact input {
  width: 50px;
  height: 26px;
}

.maple-qty.is-compact .maple-qty__btn {
  width: 24px;
  height: 26px;
}

.maple-sell-box__estimate {
  color: var(--ui-muted);
  font-size: 13px;
  font-variant-numeric: tabular-nums;
}

.maple-sell-box__estimate strong {
  color: var(--ui-primary);
  font-size: 16px;
}

.maple-section {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 10px;
}

.maple-section__head {
  display: flex;
  min-height: 24px;
  align-items: center;
  gap: 8px;
}

.maple-section__head > i {
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--ui-primary);
}

.maple-section__head h2 {
  color: var(--ui-ink);
  font-size: 14px;
  font-weight: var(--fw-650);
}

.maple-section__head span {
  color: var(--ui-subtle);
  font-size: 12px;
}

.maple-scan-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
}

.maple-scan-bar__input {
  display: flex;
  flex: 1;
  min-width: min(100%, 240px);
  gap: 8px;
}

.maple-scan-bar__input input {
  flex: 1;
  min-width: 0;
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-strong);
  color: var(--ui-ink);
  font-size: 13px;
}

.maple-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 280px), 1fr));
  gap: 12px;
}

.maple-grid.is-goods {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 260px), 1fr));
}

.maple-shop-item {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
}

.maple-shop-item.is-selected {
  border-color: var(--ui-primary);
}

.maple-shop-item__main {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.maple-shop-item__top {
  display: flex;
  align-items: center;
  gap: 6px;
}

.maple-shop-item__main strong {
  overflow: hidden;
  color: var(--ui-ink);
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.maple-shop-item__main span {
  color: var(--ui-muted);
  font-size: 12px;
}

.maple-shop-item__main small {
  color: var(--ui-subtle);
  font-size: 11px;
}

.maple-shop-item__main small.is-ok {
  color: var(--ui-primary);
}

.maple-good {
  display: flex;
  flex-direction: column;
  justify-content: space-between;
  gap: 12px;
  padding: 14px;
}

.maple-good.is-done,
.maple-good.is-locked {
  opacity: 0.62;
}

.maple-good__top {
  display: grid;
  grid-template-columns: 48px minmax(0, 1fr);
  align-items: center;
  gap: 12px;
}

.maple-good__well {
  display: grid;
  width: 48px;
  height: 48px;
  place-items: center;
  border-radius: 12px;
  background: var(--ui-surface-soft);
}

.maple-good__well img {
  width: 76%;
  height: 76%;
  object-fit: contain;
}

.maple-good__info {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.maple-good__info strong {
  overflow: hidden;
  color: var(--ui-ink);
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.maple-good__info span {
  color: var(--ui-muted);
  font-size: 12px;
}

.maple-good__info small {
  color: var(--ui-subtle);
  font-size: 11px;
}

.maple-good__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
  padding-top: 8px;
  border-top: 1px solid var(--ui-border);
}

.maple-good__tag {
  color: var(--ui-muted);
  font-size: 12px;
}

.maple-log-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.maple-log-row {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 8px 16px;
  padding: 12px 16px;
}

.maple-log-row__who {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.maple-log-row__who strong {
  color: var(--ui-ink);
  font-size: 14px;
}

.maple-log-row__who span {
  color: var(--ui-muted);
  font-size: 12px;
}

.maple-log-row__nums {
  display: flex;
  align-items: center;
  gap: 12px;
  font-size: 13px;
  color: var(--ui-muted);
  font-variant-numeric: tabular-nums;
}

.maple-log-row__nums em {
  color: var(--ui-primary);
  font-style: normal;
  font-weight: var(--fw-600);
}

.maple-rules {
  color: var(--ui-ink);
  font-size: 13px;
  line-height: 1.75;
}

.maple-rules p {
  margin: 0 0 6px;
}

.maple-rules__empty {
  margin: 0;
  padding: 24px 0;
  color: var(--ui-muted);
  text-align: center;
}

@media (max-width: 640px) {
  .maple-stall__metrics {
    grid-template-columns: 1fr;
  }

  .maple-head__rules-label {
    display: none;
  }
}
</style>

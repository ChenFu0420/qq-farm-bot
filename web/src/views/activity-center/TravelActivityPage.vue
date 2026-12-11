<script setup lang="ts">
import type { CardDto, TravelGoodDto } from '@/stores/travel-activity'
import { NButton } from 'naive-ui/es/button'
import { NTab, NTabs } from 'naive-ui/es/tabs'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import ActivityRulesDialog from '@/components/activity/ActivityRulesDialog.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useTravelActivityStore } from '@/stores/travel-activity'

type TravelSection = 'pass' | 'travel' | 'cardbook' | 'diaries'

defineEmits<{ back: [] }>()

const store = useTravelActivityStore()
const { state, diaries, diariesLoaded, busy, error } = storeToRefs(store)
const { currentAccountId } = storeToRefs(useAccountStore())

const tab = ref<TravelSection>('pass')
const rulesOpen = ref(false)
const cardFilter = ref<'all' | 'owned' | 'missing'>('all')

const selectedDogId = ref<number>(0)
const selectedFoodId = ref<number>(0)
const selectedFoodCount = ref<number>(1)
const selectedToyId = ref<number>(0)

const period = computed(() => {
  const bp = state.value?.battlePass
  if (!bp)
    return null
  const format = (ms: number) => ms > 0 ? new Date(ms).toLocaleDateString('zh-CN', { month: 'long', day: 'numeric' }) : '待定'
  const day = (ms: number) => {
    const d = new Date(ms)
    return new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime()
  }
  const days = bp.endTime > 0 ? Math.round((day(bp.endTime) - day(state.value?.serverTime || Date.now())) / 86_400_000) : 0
  const badge = !bp.active || (bp.endTime > 0 && days < 0)
    ? '已结束'
    : days === 0
      ? '今天结束'
      : `还剩 ${days} 天`
  return { text: `${format(bp.startTime)} – ${format(bp.endTime)}`, badge, ended: badge === '已结束' }
})

const sections = computed(() => {
  const s = state.value
  const travelDot = !!(s?.travel.initialItem.pending || s?.travel.canClaimSettle || (s?.travel.letters.length || 0) > 0)
  const cardDot = !!(s && (s.cardBook.claimableRewardCount > 0 || s.cardBook.pendingGiftCount > 0))
  return [
    { key: 'pass' as const, label: '川蜀战令', icon: 'i-carbon-trophy', dot: !!s?.battlePass?.canClaimAll },
    { key: 'travel' as const, label: '宠物游历', icon: 'i-carbon-compass', dot: travelDot },
    { key: 'cardbook' as const, label: '明信片图册', icon: 'i-carbon-image-reference', dot: cardDot },
    { key: 'diaries' as const, label: '旅行日记', icon: 'i-carbon-notebook', dot: false },
  ]
})

const availableFoods = computed(() => (state.value?.travel.foods || []).filter(f => f.count > 0))
const availableToys = computed(() => (state.value?.travel.toys || []).filter(t => t.count > 0))

const filteredCards = computed<CardDto[]>(() => {
  const list = state.value?.cardBook.cards || []
  if (cardFilter.value === 'owned')
    return list.filter(c => c.owned)
  if (cardFilter.value === 'missing')
    return list.filter(c => !c.owned)
  return list
})

const cardPercent = computed(() => {
  const cb = state.value?.cardBook
  if (!cb || cb.totalCount <= 0)
    return 0
  return Math.min(100, Math.round((cb.ownedCount / cb.totalCount) * 100))
})

watch(() => state.value, (next) => {
  if (!next)
    return
  if (!next.battlePass && tab.value === 'pass')
    tab.value = 'travel'
  const dogs = next.travel.dogs || []
  if (dogs.length > 0 && !dogs.some(d => d.dogId === selectedDogId.value))
    selectedDogId.value = dogs[0]!.dogId
  const foods = availableFoods.value
  if (foods.length > 0 && !foods.some(f => f.id === selectedFoodId.value)) {
    selectedFoodId.value = foods[0]!.id
    selectedFoodCount.value = 1
  }
})

watch(tab, (nextTab) => {
  if (nextTab === 'diaries' && !diariesLoaded.value && state.value?.travel.unlocked)
    void store.operate('getDiaries')
})

function formatTime(ms?: number) {
  if (!ms || ms <= 0)
    return '—'
  return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

async function submitPlaceItem() {
  if (!selectedFoodId.value)
    return
  await store.operate('placeItem', {
    dogId: selectedDogId.value,
    foodId: selectedFoodId.value,
    foodCount: Math.max(1, Math.floor(Number(selectedFoodCount.value) || 1)),
    toyId: selectedToyId.value || 0,
    toyCount: selectedToyId.value ? 1 : 0,
  })
}

async function buyTravelGood(good: TravelGoodDto) {
  await store.operate('buyGoods', { goodsId: good.goodsId, num: 1 })
}

watch(currentAccountId, () => {
  void store.load()
}, { immediate: true })
</script>

<template>
  <section class="sichuan">
    <header class="sichuan-head">
      <div class="sichuan-head__lead">
        <NButton quaternary circle title="返回活动列表" aria-label="返回活动列表" @click="$emit('back')">
          <template #icon>
            <span class="i-carbon-arrow-left" />
          </template>
        </NButton>
        <img src="/activity-assets/travel/icon.png" alt="" width="32" height="32" class="sichuan-head__icon">
        <div class="min-w-0">
          <h1>{{ state?.title || '川蜀纪行' }}</h1>
          <p v-if="period">
            <span class="i-carbon-calendar" aria-hidden="true" />{{ period.text }}
            <span class="sichuan-head__badge" :class="{ 'is-ended': period.ended }">{{ period.badge }}</span>
          </p>
          <p v-else>
            宠物游历 · 明信片图册 · 纪行战令
          </p>
        </div>
      </div>
      <div class="sichuan-head__actions">
        <NButton quaternary :disabled="!state?.battlePass?.rules.length" title="活动说明" @click="rulesOpen = true">
          <template #icon>
            <span class="i-carbon-information" />
          </template>
          <span class="sichuan-head__rules-label">活动说明</span>
        </NButton>
        <NButton quaternary circle :loading="busy" title="刷新数据" @click="store.load({ includeDiaries: tab === 'diaries' })">
          <template #icon>
            <span class="i-carbon-renew" />
          </template>
        </NButton>
      </div>
    </header>

    <!-- 核心物资栏 -->
    <div v-if="state" class="sichuan-wallet">
      <div class="sichuan-chip">
        <img v-if="state.items.exp.image" :src="state.items.exp.image" alt="" width="20" height="20">
        <span>{{ state.items.exp.name }}</span>
        <strong>{{ state.items.exp.count.toLocaleString('zh-CN') }}</strong>
      </div>
      <div class="sichuan-chip">
        <img v-if="state.items.coin.image" :src="state.items.coin.image" alt="" width="20" height="20">
        <span>{{ state.items.coin.name }}</span>
        <strong>{{ state.items.coin.count.toLocaleString('zh-CN') }}</strong>
      </div>
      <div class="sichuan-chip">
        <img v-if="state.items.fragment.image" :src="state.items.fragment.image" alt="" width="20" height="20">
        <span>{{ state.items.fragment.name }}</span>
        <strong>{{ state.items.fragment.count.toLocaleString('zh-CN') }}</strong>
      </div>
    </div>

    <NTabs v-model:value="tab" type="line" class="sichuan-tabs" aria-label="川蜀纪行模块">
      <NTab v-for="section in sections" :key="section.key" :name="section.key">
        <span class="sichuan-tab">
          <span :class="section.icon" aria-hidden="true" />
          {{ section.label }}
          <i v-if="section.dot" class="sichuan-tab__dot" aria-label="有可领取奖励" />
        </span>
      </NTab>
    </NTabs>

    <div class="sichuan-content">
      <p v-if="error" class="sichuan-error" role="alert">
        <span class="i-carbon-warning-alt" aria-hidden="true" />{{ error }}
      </p>

      <EmptyState v-if="!currentAccountId" title="请先选择账号" icon="i-carbon-user-avatar" />
      <EmptyState
        v-else-if="!state"
        :title="busy ? '正在读取川蜀纪行数据' : '暂未获取到活动数据'"
        :icon="busy ? 'i-svg-spinners-90-ring-with-bg' : 'i-carbon-compass'"
      >
        <NButton v-if="!busy" secondary @click="store.load()">
          重新读取
        </NButton>
      </EmptyState>

      <template v-else>
        <!-- 页签 1：川蜀战令 -->
        <template v-if="tab === 'pass'">
          <EmptyState v-if="!state.battlePass" title="川蜀纪行战令暂未开放" icon="i-carbon-trophy" />
          <template v-else>
            <section class="sichuan-card sichuan-bar">
              <div class="sichuan-bar__value">
                <span>战令等级</span>
                <strong>Lv.{{ state.battlePass.level }} <small>/ {{ state.battlePass.maxLevel }}</small></strong>
              </div>
              <div class="sichuan-bar__info">
                <span>
                  当前探险经验：<b>{{ state.battlePass.score.toLocaleString('zh-CN') }}</b>
                  <template v-if="state.battlePass.nextNeedScore > state.battlePass.score">
                    （下一档需 {{ state.battlePass.nextNeedScore.toLocaleString('zh-CN') }}）
                  </template>
                </span>
                <small>{{ state.battlePass.unlocked ? '已解锁进阶战令（双轨奖励可领）' : '免费轨生效中（进阶奖励需游戏内解锁）' }}</small>
              </div>
              <NButton
                :type="state.battlePass.canClaimAll ? 'primary' : 'default'"
                :secondary="!state.battlePass.canClaimAll"
                :disabled="busy || !state.battlePass.canClaimAll"
                @click="store.operate('claimPass', { tierId: 0 })"
              >
                {{ state.battlePass.canClaimAll ? `一键领取 (${state.battlePass.claimableCount})` : '暂无可领档位' }}
              </NButton>
            </section>

            <div class="sichuan-grid">
              <article
                v-for="tier in state.battlePass.tiers"
                :key="tier.tierId"
                class="sichuan-card sichuan-tier"
                :class="{ 'is-ready': tier.canClaim, 'is-done': tier.reached && !tier.canClaim }"
              >
                <div class="sichuan-tier__head">
                  <strong>第 {{ tier.tierId }} 级</strong>
                  <span>需 {{ tier.needScore }} 经验</span>
                </div>
                <div class="sichuan-tier__rows">
                  <div class="sichuan-tier__row">
                    <span class="sichuan-tag">免费</span>
                    <div class="sichuan-reward-inline">
                      <span v-for="item in tier.freeRewards" :key="item.id" class="sichuan-mini-item">
                        <img v-if="item.image" :src="item.image" alt="" width="18" height="18">
                        {{ item.name }} ×{{ item.count }}
                      </span>
                    </div>
                    <em v-if="tier.freeClaimed" class="is-done">已领</em>
                  </div>
                  <div class="sichuan-tier__row">
                    <span class="sichuan-tag is-paid">进阶</span>
                    <div class="sichuan-reward-inline">
                      <span v-for="item in tier.paidRewards" :key="item.id" class="sichuan-mini-item">
                        <img v-if="item.image" :src="item.image" alt="" width="18" height="18">
                        {{ item.name }} ×{{ item.count }}
                      </span>
                    </div>
                    <em v-if="tier.paidClaimed" class="is-done">已领</em>
                  </div>
                </div>
                <div class="sichuan-tier__foot">
                  <span class="sichuan-tier__status">
                    {{ tier.canClaim ? '可领取' : tier.reached ? '已达成' : '未解锁' }}
                  </span>
                  <NButton
                    v-if="tier.canClaim"
                    size="tiny"
                    type="primary"
                    :disabled="busy"
                    @click="store.operate('claimPass', { tierId: tier.tierId })"
                  >
                    领取
                  </NButton>
                </div>
              </article>
            </div>
          </template>
        </template>

        <!-- 页签 2：宠物游历 -->
        <template v-else-if="tab === 'travel'">
          <EmptyState v-if="!state.travel.unlocked" title="当前账号尚未解锁宠物游历系统" icon="i-carbon-compass" />
          <template v-else>
            <!-- 快捷待办操作栏 -->
            <section class="sichuan-card sichuan-bar">
              <div class="sichuan-bar__value">
                <span>游历等级</span>
                <strong>Lv.{{ state.travel.profile.level }}</strong>
              </div>
              <div class="sichuan-bar__info">
                <span>经验 {{ state.travel.profile.exp }} / {{ state.travel.profile.nextLevelExp }}</span>
                <small v-if="state.travel.travelEndAt && state.travel.travelEndAt > state.serverTime">
                  预计返程：{{ formatTime(state.travel.travelEndAt) }}
                </small>
                <small v-else-if="state.travel.canClaimSettle">萌宠已游历归来，请及时结算收获！</small>
                <small v-else>配置食物与玩具即可安排萌宠出发探险四川</small>
              </div>
              <div class="sichuan-bar__actions">
                <NButton
                  v-if="state.travel.initialItem.pending"
                  type="primary"
                  :disabled="busy"
                  @click="store.operate('claimInitialItem')"
                >
                  领取初始礼包
                </NButton>
                <NButton
                  v-if="state.travel.canClaimSettle"
                  type="primary"
                  :disabled="busy"
                  @click="store.operate('claimSettle')"
                >
                  结算游历收获
                </NButton>
                <NButton
                  v-if="state.travel.letters.length"
                  type="primary"
                  secondary
                  :disabled="busy"
                  @click="store.operate('claimLetter', { uid: 0 })"
                >
                  领取全部信件 ({{ state.travel.letters.length }})
                </NButton>
              </div>
            </section>

            <!-- 待结算收益预览 -->
            <section v-if="state.travel.pendingSettle" class="sichuan-card sichuan-settle">
              <h3>游历归来收获预览</h3>
              <p v-if="state.travel.pendingSettle.cityNames.length">
                本次探访城市：<b>{{ state.travel.pendingSettle.cityNames.join('、') }}</b>
              </p>
              <div class="sichuan-reward-inline">
                <span v-for="(item, idx) in state.travel.pendingSettle.rewards" :key="idx" class="sichuan-chip">
                  <img v-if="item.image" :src="item.image" alt="" width="18" height="18">
                  {{ item.name }} ×{{ item.count }}
                </span>
              </div>
            </section>

            <!-- 萌宠状态与行囊出发 -->
            <section class="sichuan-card sichuan-dispatch">
              <div class="sichuan-section__head">
                <i />
                <h2>萌宠状态与行囊出发</h2>
              </div>
              <div class="sichuan-dogs">
                <div v-for="dog in state.travel.dogs" :key="dog.dogId" class="sichuan-dog">
                  <strong>{{ dog.name }}</strong>
                  <span class="sichuan-tag" :class="{ 'is-ready': dog.phase === 3 }">{{ dog.phaseText }}</span>
                  <small v-if="dog.fatigued">休息至 {{ formatTime(dog.fatigueUntil) }}</small>
                </div>
              </div>

              <div v-if="state.travel.canStartTravel" class="sichuan-form">
                <label>
                  <span>选择萌宠</span>
                  <select v-model.number="selectedDogId">
                    <option v-for="dog in state.travel.dogs" :key="dog.dogId" :value="dog.dogId">
                      {{ dog.name }}（{{ dog.phaseText }}）
                    </option>
                  </select>
                </label>
                <label>
                  <span>携带食物</span>
                  <select v-model.number="selectedFoodId">
                    <option v-if="!availableFoods.length" :value="0">暂无库存食物（请在下方购买）</option>
                    <option v-for="food in availableFoods" :key="food.id" :value="food.id">
                      {{ food.name }}（余 {{ food.count }} · {{ food.travelMinutes }}分钟）
                    </option>
                  </select>
                </label>
                <label>
                  <span>携带玩具（可选）</span>
                  <select v-model.number="selectedToyId">
                    <option :value="0">不携带玩具</option>
                    <option v-for="toy in availableToys" :key="toy.id" :value="toy.id">
                      {{ toy.name }}（余 {{ toy.count }}）
                    </option>
                  </select>
                </label>
                <NButton
                  type="primary"
                  :disabled="busy || !selectedFoodId"
                  @click="submitPlaceItem"
                >
                  装包出发
                </NButton>
              </div>
            </section>

            <!-- 旅行信件 -->
            <section v-if="state.travel.letters.length" class="sichuan-section">
              <div class="sichuan-section__head">
                <i />
                <h2>旅途来信</h2>
                <span>{{ state.travel.letters.length }} 封待领</span>
              </div>
              <div class="sichuan-grid">
                <article v-for="letter in state.travel.letters" :key="letter.uid" class="sichuan-card sichuan-letter">
                  <p>{{ letter.content }}</p>
                  <div class="sichuan-letter__foot">
                    <span v-for="r in letter.rewards" :key="r.id">{{ r.name }} ×{{ r.count }}</span>
                    <NButton size="tiny" type="primary" :disabled="busy" @click="store.operate('claimLetter', { uid: letter.uid })">
                      领取
                    </NButton>
                  </div>
                </article>
              </div>
            </section>

            <!-- 游历补给商店 -->
            <section v-if="state.travel.goods.length" class="sichuan-section">
              <div class="sichuan-section__head">
                <i />
                <h2>游历补给商店</h2>
              </div>
              <div class="sichuan-grid">
                <article v-for="good in state.travel.goods" :key="good.goodsId" class="sichuan-card sichuan-good">
                  <div class="sichuan-good__lead">
                    <img v-if="good.item.image" :src="good.item.image" alt="" width="36" height="36">
                    <div>
                      <strong>{{ good.item.name }} ×{{ good.item.count }}</strong>
                      <span>单价 {{ good.price }} · {{ good.remaining === null ? '不限购' : `余 ${good.remaining}` }}</span>
                    </div>
                  </div>
                  <NButton
                    size="small"
                    secondary
                    :disabled="busy || !good.unlocked || good.soldOut"
                    @click="buyTravelGood(good)"
                  >
                    {{ good.soldOut ? '已售罄' : !good.unlocked ? '未解锁' : '购买' }}
                  </NButton>
                </article>
              </div>
            </section>

            <!-- 四川城市探索 -->
            <section v-if="state.travel.cities.length" class="sichuan-section">
              <div class="sichuan-section__head">
                <i />
                <h2>川蜀探索足迹</h2>
                <span>已探访 {{ state.travel.cities.filter(c => c.visited).length }} / {{ state.travel.cities.length }} 城</span>
              </div>
              <div class="sichuan-grid is-small">
                <article
                  v-for="city in state.travel.cities"
                  :key="city.cityId"
                  class="sichuan-card sichuan-city"
                  :class="{ 'is-unvisited': !city.visited }"
                >
                  <strong>{{ city.name }} <small v-if="city.isHidden">隐藏</small></strong>
                  <p>{{ city.desc }}</p>
                  <span>探访 {{ city.visitCount }} 次 · 明信片 {{ city.activatedCount }}/{{ city.totalCards }}</span>
                </article>
              </div>
            </section>
          </template>
        </template>

        <!-- 页签 3：明信片图册 -->
        <template v-else-if="tab === 'cardbook'">
          <EmptyState v-if="!state.cardBook.unlocked" title="当前账号尚未解锁明信片图册" icon="i-carbon-image-reference" />
          <template v-else>
            <section class="sichuan-card sichuan-bar">
              <div class="sichuan-bar__value">
                <span>{{ state.cardBook.bookName }}</span>
                <strong>{{ state.cardBook.ownedCount }} <small>/ {{ state.cardBook.totalCount }} 张</small></strong>
              </div>
              <div class="sichuan-bar__progress">
                <span>收集进度 {{ cardPercent }}% · 持有碎片 {{ state.cardBook.fragment.count }}</span>
                <div class="sichuan-track">
                  <i :style="{ width: `${cardPercent}%` }" />
                </div>
              </div>
              <div class="sichuan-bar__actions">
                <NButton
                  :type="state.cardBook.claimableRewardCount > 0 ? 'primary' : 'default'"
                  :secondary="state.cardBook.claimableRewardCount <= 0"
                  :disabled="busy || state.cardBook.claimableRewardCount <= 0"
                  @click="store.operate('claimBookReward', { rewardId: 0, bookId: state.cardBook.bookId })"
                >
                  {{ state.cardBook.claimableRewardCount > 0 ? `领取进度奖励 (${state.cardBook.claimableRewardCount})` : '暂无进度奖励' }}
                </NButton>
                <NButton
                  v-if="state.cardBook.pendingGiftCount > 0"
                  type="primary"
                  secondary
                  :disabled="busy"
                  @click="store.operate('claimCardGift', { messageId: 'all' })"
                >
                  领取全部赠卡 ({{ state.cardBook.pendingGiftCount }})
                </NButton>
              </div>
            </section>

            <!-- 进度奖励档位 -->
            <div class="sichuan-grid is-small">
              <article
                v-for="row in state.cardBook.progressRewards"
                :key="row.id"
                class="sichuan-card sichuan-progress-card"
                :class="{ 'is-ready': row.canClaim, 'is-done': row.claimed }"
              >
                <strong>集齐 {{ row.requiredCount }} 张</strong>
                <div class="sichuan-reward-inline">
                  <span v-for="item in row.rewards" :key="item.id" class="sichuan-mini-item">
                    <img v-if="item.image" :src="item.image" alt="" width="18" height="18">
                    {{ item.name }} ×{{ item.count }}
                  </span>
                </div>
                <NButton
                  v-if="row.canClaim"
                  size="tiny"
                  type="primary"
                  :disabled="busy"
                  @click="store.operate('claimBookReward', { rewardId: row.id, bookId: row.bookId })"
                >
                  领取
                </NButton>
                <small v-else>{{ row.claimed ? '已领取' : '未达成' }}</small>
              </article>
            </div>

            <!-- 收件箱 -->
            <section v-if="state.cardBook.inbox.length" class="sichuan-section">
              <div class="sichuan-section__head">
                <i />
                <h2>明信片收件箱</h2>
                <span>{{ state.cardBook.inbox.length }} 条消息</span>
              </div>
              <div class="sichuan-grid">
                <article v-for="msg in state.cardBook.inbox" :key="msg.messageId" class="sichuan-card sichuan-inbox">
                  <div>
                    <strong>{{ msg.senderName || `好友 #${msg.fromGid}` }}</strong>
                    <span>{{ msg.type === 1 ? '向你赠送了' : '向你请求了' }}「{{ msg.cardName }}」</span>
                  </div>
                  <div class="sichuan-bar__actions">
                    <NButton
                      v-if="msg.type === 1"
                      size="tiny"
                      type="primary"
                      :disabled="busy"
                      @click="store.operate('claimCardGift', { messageId: msg.messageId })"
                    >
                      收下
                    </NButton>
                    <template v-else>
                      <NButton size="tiny" type="primary" :disabled="busy" @click="store.operate('agreeCardRequest', { messageId: msg.messageId })">
                        赠送
                      </NButton>
                      <NButton size="tiny" quaternary :disabled="busy" @click="store.operate('rejectCardRequest', { messageId: msg.messageId })">
                        忽略
                      </NButton>
                    </template>
                  </div>
                </article>
              </div>
            </section>

            <!-- 明信片列表 -->
            <section class="sichuan-section">
              <div class="sichuan-section__head">
                <i />
                <h2>明信片一览</h2>
                <div class="sichuan-filter">
                  <button type="button" :class="{ active: cardFilter === 'all' }" @click="cardFilter = 'all'">
                    全部 ({{ state.cardBook.cards.length }})
                  </button>
                  <button type="button" :class="{ active: cardFilter === 'owned' }" @click="cardFilter = 'owned'">
                    已拥有 ({{ state.cardBook.ownedCount }})
                  </button>
                  <button type="button" :class="{ active: cardFilter === 'missing' }" @click="cardFilter = 'missing'">
                    未收集 ({{ state.cardBook.totalCount - state.cardBook.ownedCount }})
                  </button>
                </div>
              </div>
              <div class="sichuan-grid is-small">
                <article
                  v-for="card in filteredCards"
                  :key="card.id"
                  class="sichuan-card sichuan-card-item"
                  :class="{ 'is-unvisited': !card.owned }"
                >
                  <div class="sichuan-card-item__top">
                    <strong>{{ card.name }}</strong>
                    <span>{{ '★'.repeat(card.starLevel) }}</span>
                  </div>
                  <p>{{ card.desc }}</p>
                  <div class="sichuan-card-item__foot">
                    <small v-if="card.owned">持有 ×{{ Math.max(1, card.count) }}</small>
                    <small v-else>需 {{ card.unlockFragmentCost }} 碎片</small>
                    <NButton
                      v-if="!card.owned && card.unlockFragmentCost > 0"
                      size="tiny"
                      :type="card.canUnlockByFragment ? 'primary' : 'default'"
                      :secondary="!card.canUnlockByFragment"
                      :disabled="busy || !card.canUnlockByFragment"
                      @click="store.operate('unlockCard', { cardId: card.id })"
                    >
                      碎片解锁
                    </NButton>
                  </div>
                </article>
              </div>
            </section>
          </template>
        </template>

        <!-- 页签 4：旅行日记 -->
        <template v-else-if="tab === 'diaries'">
          <div v-if="diaries.length" class="sichuan-diary-list">
            <article v-for="entry in diaries" :key="entry.tripId" class="sichuan-card sichuan-diary">
              <div class="sichuan-diary__head">
                <strong>{{ entry.cityName || '川蜀旅途' }} <small v-if="entry.hiddenCityName">· {{ entry.hiddenCityName }}</small></strong>
                <span>{{ entry.date || formatTime(entry.arrivedAt) }} · {{ entry.weather || '晴' }}</span>
              </div>
              <p>{{ entry.content }}</p>
              <div v-if="entry.rewards.length" class="sichuan-reward-inline">
                <span v-for="(r, idx) in entry.rewards" :key="idx" class="sichuan-mini-item">
                  <img v-if="r.image" :src="r.image" alt="" width="16" height="16">
                  {{ r.name }} ×{{ r.count }}
                </span>
              </div>
            </article>
          </div>
          <EmptyState v-else title="暂无宠物旅行日记" icon="i-carbon-notebook" />
        </template>
      </template>
    </div>

    <ActivityRulesDialog :open="rulesOpen" title="川蜀纪行 · 活动说明" @close="rulesOpen = false">
      <div v-if="state?.battlePass?.rules.length" class="sichuan-rules">
        <p v-for="(line, index) in state.battlePass.rules" :key="index">
          {{ line }}
        </p>
      </div>
      <p v-else class="sichuan-rules__empty">
        暂无活动说明
      </p>
    </ActivityRulesDialog>
  </section>
</template>

<style scoped>
.sichuan {
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding-bottom: 24px;
}

.sichuan h1,
.sichuan h2,
.sichuan h3,
.sichuan p {
  margin: 0;
}

.sichuan-head {
  display: flex;
  min-height: 44px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 16px;
}

.sichuan-head__lead {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
}

.sichuan-head__icon {
  flex: none;
  object-fit: contain;
}

.sichuan-head h1 {
  color: var(--ui-ink);
  font-size: 22px;
  font-weight: var(--fw-700);
  line-height: 1.3;
}

.sichuan-head p {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  color: var(--ui-muted);
  font-size: 12px;
}

.sichuan-head__badge {
  margin-left: 4px;
  padding: 0 7px;
  border-radius: 999px;
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
  font-weight: var(--fw-600);
  line-height: 18px;
}

.sichuan-head__badge.is-ended {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}

.sichuan-head__actions {
  display: flex;
  align-items: center;
  gap: 4px;
}

.sichuan-wallet {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 12px;
}

.sichuan-chip {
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

.sichuan-chip strong {
  color: var(--ui-ink);
  font-weight: var(--fw-700);
}

.sichuan-tabs {
  margin-top: 8px;
}

.sichuan-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.sichuan-tab__dot {
  position: absolute;
  top: -1px;
  right: -9px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ui-danger);
}

.sichuan-content {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 14px;
  padding-top: 16px;
}

.sichuan-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--ui-radius-control);
  font-size: 13px;
  color: var(--ui-danger);
  background: var(--ui-danger-soft);
}

.sichuan-card {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
  box-shadow:
    inset 0 1px 0 var(--glass-highlight),
    var(--ui-shadow-sm);
}

.sichuan-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px 24px;
  padding: 16px 20px;
}

.sichuan-bar__value {
  display: flex;
  flex-direction: column;
}

.sichuan-bar__value span {
  color: var(--ui-muted);
  font-size: 12px;
}

.sichuan-bar__value strong {
  color: var(--ui-ink);
  font-size: 22px;
  font-weight: var(--fw-700);
}

.sichuan-bar__value small {
  color: var(--ui-muted);
  font-size: 13px;
  font-weight: var(--fw-500);
}

.sichuan-bar__info,
.sichuan-bar__progress {
  display: flex;
  flex: 1;
  min-width: min(100%, 240px);
  flex-direction: column;
  gap: 5px;
  color: var(--ui-muted);
  font-size: 13px;
}

.sichuan-bar__info small {
  color: var(--ui-subtle);
  font-size: 12px;
}

.sichuan-bar__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sichuan-track {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--ui-surface-soft);
}

.sichuan-track i {
  display: block;
  height: 100%;
  background: linear-gradient(90deg, #9fd17d, var(--ui-primary));
}

.sichuan-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sichuan-section__head {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 8px;
}

.sichuan-section__head > i {
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--ui-primary);
}

.sichuan-section__head h2 {
  color: var(--ui-ink);
  font-size: 14px;
  font-weight: var(--fw-650);
}

.sichuan-section__head span {
  color: var(--ui-subtle);
  font-size: 12px;
}

.sichuan-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr));
  gap: 12px;
}

.sichuan-grid.is-small {
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 215px), 1fr));
}

.sichuan-tier {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
}

.sichuan-tier.is-ready,
.sichuan-progress-card.is-ready {
  border-color: color-mix(in srgb, var(--ui-primary) 45%, var(--ui-border));
  background: color-mix(in srgb, var(--ui-primary-soft) 55%, var(--ui-surface));
}

.sichuan-tier.is-done,
.sichuan-progress-card.is-done,
.is-unvisited {
  opacity: 0.65;
}

.sichuan-tier__head,
.sichuan-tier__foot {
  display: flex;
  align-items: center;
  justify-content: space-between;
  font-size: 12px;
  color: var(--ui-muted);
}

.sichuan-tier__head strong {
  color: var(--ui-ink);
  font-size: 14px;
}

.sichuan-tier__rows {
  display: flex;
  flex-direction: column;
  gap: 6px;
}

.sichuan-tier__row {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 12px;
}

.sichuan-tier__row em.is-done {
  margin-left: auto;
  color: var(--ui-primary);
  font-style: normal;
}

.sichuan-tag {
  padding: 1px 6px;
  border-radius: 6px;
  font-size: 11px;
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
  white-space: nowrap;
}

.sichuan-tag.is-paid {
  color: #b45309;
  background: rgba(245, 158, 11, 0.16);
}

.sichuan-tag.is-ready {
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
}

.sichuan-reward-inline {
  display: flex;
  flex-wrap: wrap;
  gap: 6px;
}

.sichuan-mini-item {
  display: inline-flex;
  align-items: center;
  gap: 4px;
  font-size: 12px;
  color: var(--ui-ink);
}

.sichuan-settle,
.sichuan-dispatch {
  display: flex;
  flex-direction: column;
  gap: 12px;
  padding: 16px 18px;
}

.sichuan-dogs {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.sichuan-dog {
  display: inline-flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  border-radius: 10px;
  background: var(--ui-surface-soft);
  font-size: 13px;
}

.sichuan-form {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-end;
  gap: 12px;
  padding-top: 8px;
  border-top: 1px solid var(--ui-border);
}

.sichuan-form label {
  display: flex;
  flex-direction: column;
  gap: 4px;
  font-size: 12px;
  color: var(--ui-muted);
}

.sichuan-form select {
  height: 34px;
  padding: 0 10px;
  border: 1px solid var(--ui-border);
  border-radius: 8px;
  background: var(--ui-surface-strong);
  color: var(--ui-ink);
  font-size: 13px;
}

.sichuan-letter,
.sichuan-city,
.sichuan-progress-card,
.sichuan-card-item {
  display: flex;
  flex-direction: column;
  gap: 8px;
  padding: 12px 14px;
}

.sichuan-letter p,
.sichuan-city p,
.sichuan-card-item p {
  color: var(--ui-muted);
  font-size: 12px;
  line-height: 1.5;
}

.sichuan-letter__foot,
.sichuan-card-item__top,
.sichuan-card-item__foot,
.sichuan-good,
.sichuan-inbox {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 8px;
}

.sichuan-good,
.sichuan-inbox {
  padding: 12px 14px;
}

.sichuan-good__lead {
  display: flex;
  align-items: center;
  gap: 10px;
}

.sichuan-good__lead div,
.sichuan-inbox > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.sichuan-good__lead span,
.sichuan-inbox span,
.sichuan-city span {
  color: var(--ui-muted);
  font-size: 12px;
}

.sichuan-filter {
  display: flex;
  gap: 6px;
  margin-left: auto;
}

.sichuan-filter button {
  padding: 2px 10px;
  border: 1px solid var(--ui-border);
  border-radius: 999px;
  background: var(--ui-surface);
  color: var(--ui-muted);
  font-size: 12px;
  cursor: pointer;
}

.sichuan-filter button.active {
  border-color: var(--ui-primary);
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
}

.sichuan-diary-list {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.sichuan-diary {
  display: flex;
  flex-direction: column;
  gap: 6px;
  padding: 14px 16px;
}

.sichuan-diary__head {
  display: flex;
  justify-content: space-between;
  gap: 10px;
  font-size: 13px;
}

.sichuan-diary__head span {
  color: var(--ui-muted);
  font-size: 12px;
}

.sichuan-diary p {
  color: var(--ui-ink);
  font-size: 13px;
  line-height: 1.6;
}

.sichuan-rules {
  color: var(--ui-ink);
  font-size: 13px;
  line-height: 1.75;
}

.sichuan-rules__empty {
  padding: 24px 0;
  color: var(--ui-muted);
  text-align: center;
}

@media (max-width: 640px) {
  .sichuan-head__rules-label {
    display: none;
  }
}
</style>

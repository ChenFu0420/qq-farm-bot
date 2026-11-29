<script setup lang="ts">
import { NButton } from 'naive-ui/es/button'
import { NTab, NTabs } from 'naive-ui/es/tabs'
import { storeToRefs } from 'pinia'
import { computed, ref, watch } from 'vue'
import ActivityRulesDialog from '@/components/activity/ActivityRulesDialog.vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useFriendRecallStore } from '@/stores/friend-recall'

type RecallSection = 'recall' | 'returner'

defineEmits<{ back: [] }>()

const store = useFriendRecallStore()
const { state, busy, error } = storeToRefs(store)
const { currentAccountId } = storeToRefs(useAccountStore())

const tab = ref<RecallSection>('recall')
const rulesOpen = ref(false)

const disabled = computed(() => busy.value || !state.value?.active)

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
  const badge = !s.active || (s.endTime > 0 && days < 0)
    ? '已结束'
    : days === 0
      ? '今天结束'
      : `还剩 ${days} 天`
  return {
    text: `${format(s.startTime)} – ${format(s.endTime)}`,
    badge,
    ended: badge === '已结束',
  }
})

const sections = computed(() => {
  const s = state.value
  return [
    { key: 'recall' as const, label: '召回故友', icon: 'i-carbon-user-multiple', dot: !!s?.recall.canClaim },
    { key: 'returner' as const, label: '回归专属福利', icon: 'i-carbon-gift', dot: !!s?.returner.canClaim },
  ]
})

const recallPercent = computed(() => {
  const r = state.value?.recall
  if (!r || r.maxTotal <= 0)
    return 0
  return Math.min(100, Math.max(0, Math.round((r.totalSuccess / r.maxTotal) * 100)))
})

const allRules = computed(() => {
  const s = state.value
  if (!s)
    return []
  return [...s.rules, ...s.buffRules]
})

function formatDate(ms: number) {
  if (!ms || ms <= 0)
    return '未知'
  return new Date(ms).toLocaleDateString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
  })
}

function formatDateTime(ms: number) {
  if (!ms || ms <= 0)
    return '未激活'
  return new Date(ms).toLocaleString('zh-CN', {
    month: '2-digit',
    day: '2-digit',
    hour: '2-digit',
    minute: '2-digit',
  })
}

watch(currentAccountId, () => {
  void store.request()
}, { immediate: true })
</script>

<template>
  <section class="recall">
    <header class="recall-head">
      <div class="recall-head__lead">
        <NButton quaternary circle title="返回活动列表" aria-label="返回活动列表" @click="$emit('back')">
          <template #icon>
            <span class="i-carbon-arrow-left" />
          </template>
        </NButton>
        <img src="/activity-assets/friend-recall/icon.png" alt="" width="32" height="32" class="recall-head__icon">
        <div class="recall-head__text min-w-0">
          <h1>{{ state?.title || '故友重逢' }}</h1>
          <p v-if="period">
            <span class="i-carbon-calendar" aria-hidden="true" />{{ period.text }}
            <span class="recall-head__badge" :class="{ 'is-ended': period.ended }">{{ period.badge }}</span>
          </p>
        </div>
      </div>
      <div class="recall-head__actions">
        <NButton quaternary :disabled="!state" title="活动说明" aria-label="活动说明" @click="rulesOpen = true">
          <template #icon>
            <span class="i-carbon-information" />
          </template>
          <span class="recall-head__rules-label">活动说明</span>
        </NButton>
        <NButton quaternary circle :loading="busy" title="刷新活动" aria-label="刷新活动" @click="store.request()">
          <template #icon>
            <span class="i-carbon-renew" />
          </template>
        </NButton>
      </div>
    </header>

    <NTabs v-model:value="tab" type="line" class="recall-tabs" aria-label="故友重逢玩法">
      <NTab v-for="section in sections" :key="section.key" :name="section.key">
        <span class="recall-tab">
          <span :class="section.icon" aria-hidden="true" />
          {{ section.label }}
          <i v-if="section.dot" class="recall-tab__dot" aria-label="有可领取奖励" />
        </span>
      </NTab>
    </NTabs>

    <div class="recall-content">
      <p v-if="error" class="recall-error" role="alert">
        <span class="i-carbon-warning-alt" aria-hidden="true" />{{ error }}
      </p>

      <EmptyState v-if="!currentAccountId" title="请先选择账号" icon="i-carbon-user-avatar" />
      <EmptyState
        v-else-if="!state"
        :title="busy ? '正在读取故友重逢进度' : '暂未获取到活动数据'"
        :icon="busy ? 'i-svg-spinners-90-ring-with-bg' : 'i-carbon-user-multiple'"
      >
        <NButton v-if="!busy" secondary @click="store.request()">
          重新读取
        </NButton>
      </EmptyState>

      <template v-else>
        <p v-if="!state.active" class="recall-notice">
          <span class="i-carbon-time" aria-hidden="true" />活动尚未开始或已经结束，奖励暂不可领取
        </p>

        <!-- 页签 1：召回故友 -->
        <template v-if="tab === 'recall'">
          <section class="recall-card recall-bar">
            <div class="recall-bar__value">
              <span>已成功召回</span>
              <strong>{{ state.recall.totalSuccess }} <small>/ {{ state.recall.maxTotal }} 位</small></strong>
            </div>
            <div class="recall-bar__progress">
              <div class="flex items-center justify-between gap-2">
                <span>
                  待领取召回奖励：<b>{{ state.recall.pendingCount }}</b> 份
                </span>
                <em v-if="state.recall.assistReward">
                  单次奖励：{{ state.recall.assistReward.name }} ×{{ state.recall.assistReward.count }}
                </em>
              </div>
              <div class="recall-track">
                <i :style="{ width: `${recallPercent}%` }" />
              </div>
            </div>
            <div class="recall-bar__actions">
              <NButton
                :type="state.recall.canClaim ? 'primary' : 'default'"
                :secondary="!state.recall.canClaim"
                :disabled="disabled || !state.recall.canClaim"
                @click="store.request('claimRecallReward')"
              >
                {{ state.recall.canClaim ? `领取召回奖励 (${state.recall.pendingCount})` : '暂无待领奖励' }}
              </NButton>
            </div>
          </section>

          <p class="recall-tip">
            <span class="i-carbon-chat" aria-hidden="true" />
            邀请好友需在 QQ/微信端内通过分享卡片发出；受邀好友回归登录后，可在此处一键领取召回奖励（开启「自动领取限时活动福利」后也会每日自动代领）。
          </p>

          <!-- 已召回好友 -->
          <section v-if="state.recalledFriends.length" class="recall-section">
            <div class="recall-section__head">
              <i />
              <h2>已成功召回</h2>
              <span>{{ state.recalledFriends.length }} 位好友</span>
            </div>
            <div class="recall-grid">
              <article v-for="entry in state.recalledFriends" :key="entry.player.gid" class="recall-card recall-friend is-recalled">
                <div class="recall-friend__avatar">
                  <img v-if="entry.player.avatar" :src="entry.player.avatar" alt="">
                  <span v-else class="i-carbon-user" />
                </div>
                <div class="recall-friend__info">
                  <strong>{{ entry.player.name || `好友 #${entry.player.gid}` }}</strong>
                  <span>Lv.{{ entry.player.level }} · 回归于 {{ formatDate(entry.recallTime) }}</span>
                </div>
                <span class="recall-tag is-done">已回归</span>
              </article>
            </div>
          </section>

          <!-- 可召回流失好友 -->
          <section class="recall-section">
            <div class="recall-section__head">
              <i />
              <h2>可召回故友名单</h2>
              <span>{{ state.recallableFriends.length }} 位符合条件</span>
            </div>
            <div v-if="state.recallableFriends.length" class="recall-grid">
              <article v-for="entry in state.recallableFriends" :key="entry.player.gid" class="recall-card recall-friend">
                <div class="recall-friend__avatar">
                  <img v-if="entry.player.avatar" :src="entry.player.avatar" alt="">
                  <span v-else class="i-carbon-user" />
                </div>
                <div class="recall-friend__info">
                  <strong>{{ entry.player.name || `好友 #${entry.player.gid}` }}</strong>
                  <span>Lv.{{ entry.player.level }} · GID {{ entry.player.gid }}</span>
                </div>
                <span class="recall-tag">离线 {{ entry.offlineDays }} 天</span>
              </article>
            </div>
            <EmptyState v-else title="暂无可召回的流失好友" icon="i-carbon-user-multiple" />
          </section>
        </template>

        <!-- 页签 2：回归专属福利 -->
        <template v-else-if="tab === 'returner'">
          <section class="recall-card recall-returner">
            <div class="recall-returner__head">
              <div>
                <h2>
                  {{ state.returner.isReturner ? '欢迎回到农场，回归农友特权已开启' : '当前账号非本期回归农友' }}
                </h2>
                <p v-if="state.returner.recalledBy">
                  受好友 <b>{{ state.returner.recalledBy.name || `#${state.returner.recalledBy.gid}` }}</b> 邀请重返农场
                </p>
                <p v-else>
                  长期未登录的农友重返游戏后，可在此领取回归专属礼包并享受农场收获经验加成。
                </p>
              </div>
              <NButton
                :type="state.returner.canClaim ? 'primary' : 'default'"
                :secondary="!state.returner.canClaim"
                :disabled="disabled || !state.returner.canClaim"
                @click="store.request('claimReturnGift')"
              >
                {{ state.returner.canClaim ? '领取回归专属礼包' : (state.returner.isReturner ? '回归礼包已领取' : '不符合回归条件') }}
              </NButton>
            </div>

            <ul class="recall-facts">
              <li>
                <span>回归身份</span>
                <b>{{ state.returner.isReturner ? '本期回归农友' : '常驻活跃农友' }}</b>
              </li>
              <li :class="{ 'is-ready': state.returner.buffActive }">
                <span>收获经验加成</span>
                <b>{{ state.returner.buffActive ? `+${state.returner.buffPercent}% 生效中` : `+${state.returner.buffPercent}%（未生效）` }}</b>
              </li>
              <li>
                <span>加成到期时间</span>
                <b>{{ state.returner.buffExpireTime > 0 ? formatDateTime(state.returner.buffExpireTime) : '—' }}</b>
              </li>
            </ul>
          </section>

          <section v-if="state.returner.rewards.length" class="recall-section">
            <div class="recall-section__head">
              <i />
              <h2>回归专属礼包内容</h2>
            </div>
            <div class="recall-grid">
              <article v-for="item in state.returner.rewards" :key="item.id" class="recall-card recall-reward">
                <div class="recall-reward__well">
                  <img v-if="item.image" :src="item.image" :alt="item.name">
                  <span v-else class="i-carbon-gift text-xl" />
                </div>
                <div class="recall-reward__info">
                  <strong>{{ item.name }}</strong>
                  <span>数量 ×{{ item.count }}</span>
                </div>
              </article>
            </div>
          </section>
        </template>
      </template>
    </div>

    <ActivityRulesDialog :open="rulesOpen" title="故友重逢 · 活动说明" @close="rulesOpen = false">
      <div v-if="allRules.length" class="recall-rules">
        <p v-for="(line, index) in allRules" :key="index">
          {{ line }}
        </p>
      </div>
      <p v-else class="recall-rules__empty">
        暂无活动说明
      </p>
    </ActivityRulesDialog>
  </section>
</template>

<style scoped>
.recall {
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding-bottom: 24px;
}

.recall h1,
.recall h2,
.recall h3,
.recall p {
  margin: 0;
}

.recall-head {
  display: flex;
  min-height: 44px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 16px;
}

.recall-head__lead {
  display: flex;
  min-width: 0;
  align-items: center;
  gap: 10px;
}

.recall-head__icon {
  flex: none;
  object-fit: contain;
}

.recall-head h1 {
  overflow: hidden;
  color: var(--ui-ink);
  font-size: 22px;
  font-weight: var(--fw-700);
  line-height: 1.3;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recall-head p {
  display: flex;
  align-items: center;
  gap: 5px;
  margin-top: 2px;
  color: var(--ui-muted);
  font-size: 12px;
  white-space: nowrap;
}

.recall-head__badge {
  margin-left: 4px;
  padding: 0 7px;
  border-radius: 999px;
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
  font-weight: var(--fw-600);
  line-height: 18px;
}

.recall-head__badge.is-ended {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}

.recall-head__actions {
  display: flex;
  flex: none;
  align-items: center;
  gap: 4px;
}

.recall-tabs {
  margin-top: 8px;
}

.recall-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.recall-tab__dot {
  position: absolute;
  top: -1px;
  right: -9px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ui-danger);
}

.recall-content {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 14px;
  padding-top: 16px;
}

.recall-error,
.recall-notice,
.recall-tip {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--ui-radius-control);
  font-size: 13px;
  line-height: 1.5;
}

.recall-error {
  color: var(--ui-danger);
  background: var(--ui-danger-soft);
}

.recall-notice {
  color: var(--ui-warning);
  background: var(--ui-warning-soft);
}

.recall-tip {
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
}

.recall-card {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
  box-shadow:
    inset 0 1px 0 var(--glass-highlight),
    var(--ui-shadow-sm);
}

.recall-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  gap: 12px 28px;
  padding: 16px 20px;
}

.recall-bar__value {
  display: flex;
  flex: none;
  flex-direction: column;
}

.recall-bar__value span {
  color: var(--ui-muted);
  font-size: 12px;
}

.recall-bar__value strong {
  color: var(--ui-ink);
  font-size: 24px;
  font-weight: var(--fw-700);
  line-height: 1.25;
  font-variant-numeric: tabular-nums;
}

.recall-bar__value small {
  margin-left: 4px;
  color: var(--ui-muted);
  font-size: 13px;
  font-weight: var(--fw-500);
}

.recall-bar__progress {
  display: flex;
  min-width: min(100%, 240px);
  flex: 1;
  flex-direction: column;
  gap: 8px;
  color: var(--ui-muted);
  font-size: 12px;
  font-variant-numeric: tabular-nums;
}

.recall-bar__progress em {
  color: var(--ui-subtle);
  font-style: normal;
}

.recall-bar__actions {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.recall-track {
  height: 6px;
  overflow: hidden;
  border-radius: 999px;
  background: var(--ui-surface-soft);
}

.recall-track i {
  display: block;
  height: 100%;
  border-radius: inherit;
  background: linear-gradient(90deg, #9fd17d, var(--ui-primary));
  transition: width 0.35s ease;
}

.recall-section {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 10px;
}

.recall-section__head {
  display: flex;
  min-height: 24px;
  align-items: center;
  gap: 8px;
}

.recall-section__head > i {
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--ui-primary);
}

.recall-section__head h2 {
  color: var(--ui-ink);
  font-size: 14px;
  font-weight: var(--fw-650);
}

.recall-section__head span {
  color: var(--ui-subtle);
  font-size: 12px;
}

.recall-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 270px), 1fr));
  gap: 12px;
}

.recall-friend {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr) auto;
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
}

.recall-friend__avatar {
  display: grid;
  width: 42px;
  height: 42px;
  overflow: hidden;
  place-items: center;
  border-radius: 999px;
  background: var(--ui-surface-soft);
  color: var(--ui-muted);
}

.recall-friend__avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.recall-friend__info {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 2px;
}

.recall-friend__info strong {
  overflow: hidden;
  color: var(--ui-ink);
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.recall-friend__info span {
  color: var(--ui-muted);
  font-size: 12px;
}

.recall-tag {
  padding: 2px 8px;
  border-radius: 999px;
  color: var(--ui-muted);
  background: var(--ui-surface-soft);
  font-size: 12px;
  white-space: nowrap;
}

.recall-tag.is-done {
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
  font-weight: var(--fw-600);
}

.recall-returner {
  display: flex;
  flex-direction: column;
  gap: 16px;
  padding: 18px 20px;
}

.recall-returner__head {
  display: flex;
  flex-wrap: wrap;
  align-items: flex-start;
  justify-content: space-between;
  gap: 12px;
}

.recall-returner__head h2 {
  color: var(--ui-ink);
  font-size: 16px;
  font-weight: var(--fw-700);
}

.recall-returner__head p {
  margin-top: 4px;
  color: var(--ui-muted);
  font-size: 13px;
}

.recall-facts {
  display: grid;
  grid-template-columns: repeat(3, minmax(0, 1fr));
  gap: 10px;
  margin: 0;
  padding: 0;
  list-style: none;
}

.recall-facts li {
  display: flex;
  flex-direction: column;
  gap: 4px;
  padding: 12px 14px;
  border-radius: 12px;
  background: var(--ui-surface-soft);
}

.recall-facts li span {
  color: var(--ui-muted);
  font-size: 12px;
}

.recall-facts li b {
  color: var(--ui-ink);
  font-size: 15px;
  font-weight: var(--fw-700);
}

.recall-facts li.is-ready {
  background: var(--ui-primary-soft);
}

.recall-facts li.is-ready b {
  color: var(--ui-primary);
}

.recall-reward {
  display: grid;
  grid-template-columns: 46px minmax(0, 1fr);
  align-items: center;
  gap: 12px;
  padding: 12px 14px;
}

.recall-reward__well {
  display: grid;
  width: 46px;
  height: 46px;
  place-items: center;
  border-radius: 12px;
  background: var(--ui-surface-soft);
}

.recall-reward__well img {
  width: 76%;
  height: 76%;
  object-fit: contain;
}

.recall-reward__info {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.recall-reward__info strong {
  color: var(--ui-ink);
  font-size: 14px;
}

.recall-reward__info span {
  color: var(--ui-muted);
  font-size: 12px;
}

.recall-rules {
  color: var(--ui-ink);
  font-size: 13px;
  line-height: 1.75;
}

.recall-rules p {
  margin: 0 0 6px;
}

.recall-rules__empty {
  margin: 0;
  padding: 24px 0;
  color: var(--ui-muted);
  text-align: center;
}

@media (max-width: 640px) {
  .recall-facts {
    grid-template-columns: 1fr;
  }

  .recall-head__rules-label {
    display: none;
  }
}
</style>

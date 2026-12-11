<script setup lang="ts">
import type { CloseFriendDto } from '@/stores/close-friend'
import { NButton } from 'naive-ui/es/button'
import { NTab, NTabs } from 'naive-ui/es/tabs'
import { storeToRefs } from 'pinia'
import { computed, reactive, ref, watch } from 'vue'
import EmptyState from '@/components/ui/EmptyState.vue'
import { useAccountStore } from '@/stores/account'
import { useCloseFriendStore } from '@/stores/close-friend'

type CloseFriendTab = 'friends' | 'applications' | 'records'

defineEmits<{ back: [] }>()

const store = useCloseFriendStore()
const { state, busy, error } = storeToRefs(store)
const { currentAccountId } = storeToRefs(useAccountStore())

const tab = ref<CloseFriendTab>('friends')
const selectedRelation = reactive<Record<string, number>>({})

const sections = computed(() => {
  const s = state.value
  return [
    { key: 'friends' as const, label: '我的密友', icon: 'i-carbon-friendship', dot: (s?.rewardRecords.length || 0) > 0 },
    { key: 'applications' as const, label: '申请与结交', icon: 'i-carbon-user-follow', dot: (s?.applications.length || 0) > 0 },
    { key: 'records' as const, label: '互助记录', icon: 'i-carbon-catalog', dot: false },
  ]
})

function relationChoice(gid: string) {
  return selectedRelation[gid] || 4
}

function formatTime(ms: number) {
  if (!ms || ms <= 0)
    return '—'
  return new Date(ms).toLocaleString('zh-CN', { month: '2-digit', day: '2-digit', hour: '2-digit', minute: '2-digit' })
}

async function togglePrivilege(friend: CloseFriendDto, field: 'disableHelpPlant' | 'disableHelpHarvest') {
  const next = {
    gid: friend.gid,
    disableHelpPlant: friend.privilege.disableHelpPlant,
    disableHelpHarvest: friend.privilege.disableHelpHarvest,
  }
  next[field] = !next[field]
  await store.operate('setPrivilege', next)
}

watch(currentAccountId, () => {
  void store.load()
}, { immediate: true })
</script>

<template>
  <section class="cf">
    <header class="cf-head">
      <div class="cf-head__lead">
        <NButton quaternary circle title="返回活动列表" aria-label="返回活动列表" @click="$emit('back')">
          <template #icon>
            <span class="i-carbon-arrow-left" />
          </template>
        </NButton>
        <div class="cf-head__icon">
          <span class="i-carbon-friendship text-xl" />
        </div>
        <div class="min-w-0">
          <h1>密友系统</h1>
          <p>管理亲密关系、密友特权与等级里程碑奖励</p>
        </div>
      </div>
      <NButton quaternary circle :loading="busy" title="刷新密友数据" @click="store.load()">
        <template #icon>
          <span class="i-carbon-renew" />
        </template>
      </NButton>
    </header>

    <NTabs v-model:value="tab" type="line" class="cf-tabs" aria-label="密友系统">
      <NTab v-for="section in sections" :key="section.key" :name="section.key">
        <span class="cf-tab">
          <span :class="section.icon" aria-hidden="true" />
          {{ section.label }}
          <i v-if="section.dot" class="cf-tab__dot" aria-label="有待处理项" />
        </span>
      </NTab>
    </NTabs>

    <div class="cf-content">
      <p v-if="error" class="cf-error" role="alert">
        <span class="i-carbon-warning-alt" aria-hidden="true" />{{ error }}
      </p>

      <EmptyState v-if="!currentAccountId" title="请先选择账号" icon="i-carbon-user-avatar" />
      <EmptyState
        v-else-if="!state"
        :title="busy ? '正在读取密友信息' : '暂未获取到密友数据'"
        :icon="busy ? 'i-svg-spinners-90-ring-with-bg' : 'i-carbon-friendship'"
      >
        <NButton v-if="!busy" secondary @click="store.load()">
          重新读取
        </NButton>
      </EmptyState>
      <EmptyState v-else-if="!state.isOpen" title="密友系统暂未对当前账号开放" icon="i-carbon-locked" />

      <template v-else>
        <!-- 页签 1：我的密友 -->
        <template v-if="tab === 'friends'">
          <section v-if="state.rewardRecords.length" class="cf-card cf-bar">
            <div>
              <strong>有 {{ state.rewardRecords.length }} 项密友等级奖励待领取</strong>
              <p>开启「自动领取限时活动福利」后每日也会自动领取密友里程碑头像框与铭牌奖励。</p>
            </div>
            <NButton type="primary" :disabled="busy" @click="store.operate('claimReward', { all: true })">
              一键领取全部奖励
            </NButton>
          </section>

          <div v-if="state.friends.length" class="cf-grid">
            <article v-for="friend in state.friends" :key="friend.gid" class="cf-card cf-friend">
              <div class="cf-friend__top">
                <div class="cf-avatar">
                  <img v-if="friend.avatar" :src="friend.avatar" alt="">
                  <span v-else class="i-carbon-user" />
                </div>
                <div class="cf-friend__meta">
                  <div class="cf-friend__name">
                    <strong>{{ friend.remark || friend.name || `农友 #${friend.gid}` }}</strong>
                    <span class="cf-badge">{{ friend.relationName }} · Lv.{{ friend.level }}</span>
                  </div>
                  <span>亲密度 {{ friend.intimacy }} / {{ friend.nextLevelNeed }} · 本周可涨 {{ friend.weekIntimacyRemain }}</span>
                </div>
              </div>

              <div class="cf-stats">
                <span>相伴 {{ friend.socialStats.closeFriendDays }} 天</span>
                <span>互助 {{ friend.socialStats.totalHelp }} 次</span>
                <span>偷菜 {{ friend.socialStats.totalSteal }}</span>
              </div>

              <div class="cf-priv">
                <NButton
                  size="tiny"
                  :secondary="!friend.privilege.disableHelpPlant"
                  :disabled="busy"
                  @click="togglePrivilege(friend, 'disableHelpPlant')"
                >
                  {{ friend.privilege.disableHelpPlant ? '已禁帮种' : '允许帮种' }}
                </NButton>
                <NButton
                  size="tiny"
                  :secondary="!friend.privilege.disableHelpHarvest"
                  :disabled="busy"
                  @click="togglePrivilege(friend, 'disableHelpHarvest')"
                >
                  {{ friend.privilege.disableHelpHarvest ? '已禁帮收' : '允许帮收' }}
                </NButton>
              </div>
            </article>
          </div>
          <EmptyState v-else title="还没有结交密友，前往「申请与结交」邀请高亲密好友吧" icon="i-carbon-friendship" />
        </template>

        <!-- 页签 2：申请与结交 -->
        <template v-else-if="tab === 'applications'">
          <section class="cf-section">
            <div class="cf-section__head">
              <i />
              <h2>收到的密友申请</h2>
              <span>{{ state.applications.length }} 条</span>
            </div>
            <div v-if="state.applications.length" class="cf-grid">
              <article v-for="app in state.applications" :key="app.gid" class="cf-card cf-row">
                <div>
                  <strong>{{ app.name || `好友 #${app.gid}` }}</strong>
                  <span>申请成为「{{ app.relationName }}」 · {{ formatTime(app.appliedAt) }}</span>
                </div>
                <div class="cf-actions">
                  <NButton size="tiny" type="primary" :disabled="busy" @click="store.operate('acceptApplication', { gid: app.gid })">
                    同意
                  </NButton>
                  <NButton size="tiny" quaternary :disabled="busy" @click="store.operate('rejectApplication', { gid: app.gid })">
                    拒绝
                  </NButton>
                </div>
              </article>
            </div>
            <EmptyState v-else title="暂无待处理的密友申请" icon="i-carbon-user-follow" />
          </section>

          <section class="cf-section">
            <div class="cf-section__head">
              <i />
              <h2>可结交密友候选</h2>
              <span>{{ state.candidates.length }} 位符合亲密度条件</span>
            </div>
            <div v-if="state.candidates.length" class="cf-grid">
              <article v-for="cand in state.candidates" :key="cand.gid" class="cf-card cf-row">
                <div>
                  <strong>{{ cand.name || `好友 #${cand.gid}` }}</strong>
                  <span>Lv.{{ cand.playerLevel }} · 亲密度 {{ cand.intimacy }}</span>
                </div>
                <div class="cf-actions">
                  <select
                    :value="relationChoice(cand.gid)"
                    class="cf-select"
                    :disabled="busy || cand.applied"
                    @change="selectedRelation[cand.gid] = Number(($event.target as HTMLSelectElement).value)"
                  >
                    <option v-for="rel in state.relations" :key="rel.relationType" :value="rel.relationType">
                      {{ rel.name }}
                    </option>
                  </select>
                  <NButton
                    size="tiny"
                    type="primary"
                    :disabled="busy || cand.applied"
                    @click="store.operate('apply', { gid: cand.gid, relationType: relationChoice(cand.gid) })"
                  >
                    {{ cand.applied ? '已申请' : '申请' }}
                  </NButton>
                </div>
              </article>
            </div>
            <EmptyState v-else title="暂无满足亲密度门槛的候选好友" icon="i-carbon-user-multiple" />
          </section>
        </template>

        <!-- 页签 3：互助与奖励记录 -->
        <template v-else-if="tab === 'records'">
          <section v-if="state.rewardRecords.length" class="cf-section">
            <div class="cf-section__head">
              <i />
              <h2>待领等级里程碑</h2>
            </div>
            <div class="cf-grid">
              <article v-for="(rec, idx) in state.rewardRecords" :key="idx" class="cf-card cf-row">
                <div>
                  <strong>{{ rec.name || `密友 #${rec.gid}` }}（{{ rec.relationName }}）</strong>
                  <span>Lv.{{ rec.oldLevel }} → Lv.{{ rec.newLevel }}</span>
                </div>
                <NButton
                  size="tiny"
                  type="primary"
                  :disabled="busy"
                  @click="store.operate('claimReward', { gid: rec.gid, oldLevel: rec.oldLevel, newLevel: rec.newLevel })"
                >
                  领取
                </NButton>
              </article>
            </div>
          </section>

          <section class="cf-section">
            <div class="cf-section__head">
              <i />
              <h2>最近互助记录</h2>
              <span>{{ state.interactRecords.length }} 条</span>
            </div>
            <div v-if="state.interactRecords.length" class="cf-list">
              <div v-for="(rec, idx) in state.interactRecords" :key="idx" class="cf-card cf-row">
                <strong>{{ rec.name || `好友 #${rec.gid}` }}</strong>
                <span>次数 ×{{ rec.count }} · {{ formatTime(rec.time) }}</span>
              </div>
            </div>
            <EmptyState v-else title="暂无密友互助记录" icon="i-carbon-catalog" />
          </section>
        </template>
      </template>
    </div>
  </section>
</template>

<style scoped>
.cf {
  display: flex;
  min-width: 0;
  flex-direction: column;
  padding-bottom: 24px;
}

.cf h1,
.cf h2,
.cf p {
  margin: 0;
}

.cf-head {
  display: flex;
  min-height: 44px;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding-top: 16px;
}

.cf-head__lead {
  display: flex;
  align-items: center;
  gap: 10px;
}

.cf-head__icon {
  display: grid;
  width: 34px;
  height: 34px;
  place-items: center;
  border-radius: 10px;
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
}

.cf-head h1 {
  color: var(--ui-ink);
  font-size: 22px;
  font-weight: var(--fw-700);
}

.cf-head p {
  color: var(--ui-muted);
  font-size: 12px;
}

.cf-tabs {
  margin-top: 8px;
}

.cf-tab {
  position: relative;
  display: inline-flex;
  align-items: center;
  gap: 6px;
}

.cf-tab__dot {
  position: absolute;
  top: -1px;
  right: -9px;
  width: 6px;
  height: 6px;
  border-radius: 999px;
  background: var(--ui-danger);
}

.cf-content {
  display: flex;
  flex-direction: column;
  gap: 14px;
  padding-top: 16px;
}

.cf-error {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 10px 12px;
  border-radius: var(--ui-radius-control);
  font-size: 13px;
  color: var(--ui-danger);
  background: var(--ui-danger-soft);
}

.cf-card {
  border: 1px solid var(--ui-border);
  border-radius: var(--ui-radius-card);
  background: var(--ui-surface);
  box-shadow:
    inset 0 1px 0 var(--glass-highlight),
    var(--ui-shadow-sm);
}

.cf-bar {
  display: flex;
  flex-wrap: wrap;
  align-items: center;
  justify-content: space-between;
  gap: 12px;
  padding: 14px 18px;
  border-color: color-mix(in srgb, var(--ui-primary) 45%, var(--ui-border));
}

.cf-bar strong {
  color: var(--ui-ink);
  font-size: 14px;
}

.cf-bar p {
  margin-top: 3px;
  color: var(--ui-muted);
  font-size: 12px;
}

.cf-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(min(100%, 290px), 1fr));
  gap: 12px;
}

.cf-friend {
  display: flex;
  flex-direction: column;
  gap: 10px;
  padding: 14px;
}

.cf-friend__top {
  display: grid;
  grid-template-columns: 42px minmax(0, 1fr);
  align-items: center;
  gap: 10px;
}

.cf-avatar {
  display: grid;
  width: 42px;
  height: 42px;
  overflow: hidden;
  place-items: center;
  border-radius: 999px;
  background: var(--ui-surface-soft);
  color: var(--ui-muted);
}

.cf-avatar img {
  width: 100%;
  height: 100%;
  object-fit: cover;
}

.cf-friend__meta {
  display: flex;
  min-width: 0;
  flex-direction: column;
  gap: 3px;
}

.cf-friend__name {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cf-friend__name strong {
  overflow: hidden;
  color: var(--ui-ink);
  font-size: 14px;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.cf-friend__meta span {
  color: var(--ui-muted);
  font-size: 12px;
}

.cf-badge {
  padding: 1px 7px;
  border-radius: 999px;
  color: var(--ui-primary);
  background: var(--ui-primary-soft);
  font-size: 11px;
  font-weight: var(--fw-600);
  white-space: nowrap;
}

.cf-stats {
  display: flex;
  flex-wrap: wrap;
  gap: 10px;
  color: var(--ui-muted);
  font-size: 12px;
}

.cf-priv,
.cf-actions {
  display: flex;
  align-items: center;
  gap: 6px;
}

.cf-section {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.cf-section__head {
  display: flex;
  align-items: center;
  gap: 8px;
}

.cf-section__head > i {
  width: 3px;
  height: 14px;
  border-radius: 2px;
  background: var(--ui-primary);
}

.cf-section__head h2 {
  color: var(--ui-ink);
  font-size: 14px;
  font-weight: var(--fw-650);
}

.cf-section__head span {
  color: var(--ui-subtle);
  font-size: 12px;
}

.cf-row {
  display: flex;
  align-items: center;
  justify-content: space-between;
  gap: 10px;
  padding: 12px 14px;
}

.cf-row > div:first-child {
  display: flex;
  flex-direction: column;
  gap: 2px;
}

.cf-row span {
  color: var(--ui-muted);
  font-size: 12px;
}

.cf-select {
  height: 26px;
  padding: 0 6px;
  border: 1px solid var(--ui-border);
  border-radius: 6px;
  background: var(--ui-surface-strong);
  color: var(--ui-ink);
  font-size: 12px;
}

.cf-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}
</style>

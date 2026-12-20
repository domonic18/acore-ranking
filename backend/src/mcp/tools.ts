import { z } from 'zod';

import { AuctionService } from '../services/auction.service';
import { AchievementService } from '../services/achievement.service';
import { CharacterService } from '../services/character.service';
import { EncounterService } from '../services/encounter.service';
import { HardcoreService } from '../services/hardcore.service';
import { OnlineService } from '../services/online.service';
import { PlayerMapService } from '../services/playermap.service';
import { RankingService } from '../services/ranking.service';
import { CLASS_NAMES } from '../shared/enums/class.enum';
import { RACE_NAMES } from '../shared/enums/race.enum';
import { formatGold } from '../shared/utils/gold.util';
import { formatTotalTime } from '../shared/utils/time.util';

/**
 * MCP 只读工具面：全部复用 Service 层（Redis 缓存 + 吞错语义不变），零新 SQL。
 * 封禁名单（含账号名 / IP）有意不暴露；行数经 limit 收口，保护调用方模型上下文。
 */

export const MCP_LIMIT_DEFAULT = 20;
export const MCP_LIMIT_MAX = 50;

export interface McpToolContext {
  readonly tokenName: string;
  readonly clientIp: string;
  /** 按请求 Host 推导的站点根地址（如 https://rank.lokta.cn），用于拼接输出里的页面链接 */
  readonly siteBaseUrl: string;
}

export interface McpToolResult {
  readonly output: unknown;
  readonly resultCount: number | null;
}

export interface McpToolDefinition<T extends z.ZodRawShape = z.ZodRawShape> {
  readonly name: string;
  readonly title: string;
  readonly description: string;
  readonly inputSchema: T;
  // 方法签名(非箭头属性):参数双变,异构工具才能收进同一个 AnyMcpToolDefinition 列表
  execute(input: z.output<z.ZodObject<T>>, context: McpToolContext): Promise<McpToolResult>;
}

export type AnyMcpToolDefinition = McpToolDefinition<z.ZodRawShape>;

function defineTool<T extends z.ZodRawShape>(definition: McpToolDefinition<T>): McpToolDefinition<T> {
  return definition;
}

type Row = Record<string, unknown>;

const limitField = z
  .number()
  .int()
  .min(1)
  .max(MCP_LIMIT_MAX)
  .optional()
  .describe(`返回条数,默认 ${MCP_LIMIT_DEFAULT},最多 ${MCP_LIMIT_MAX}`);

const characterNameField = z
  .string()
  .min(1)
  .max(32)
  .describe('角色名,区分大小写的精确匹配');

const QUALITY_NAMES: Record<number, string> = {
  0: '劣质',
  1: '普通(白色)',
  2: '优秀(绿色)',
  3: '精良(蓝色)',
  4: '史诗(紫色)',
  5: '传说(橙色)',
  6: '神器',
  7: '传家宝',
};

const online = new OnlineService();
const ranking = new RankingService();
const hardcore = new HardcoreService();
const character = new CharacterService();
const achievement = new AchievementService();
const encounter = new EncounterService();
const auction = new AuctionService();
const playermap = new PlayerMapService();

/** 行补中文职业 / 种族名与阵营字符串;数值 ID 对模型无意义,原字段保留给需要精确值的调用方 */
function decoratePlayer(row: Row): Row {
  return {
    ...row,
    faction: row.side === 1 ? 'horde' : 'alliance',
    race_name: RACE_NAMES[Number(row.race)] ?? null,
    class_name: CLASS_NAMES[Number(row.class)] ?? null,
  };
}

function pageUrl(context: McpToolContext, path: string): string {
  return `${context.siteBaseUrl}${path}`;
}

function characterUrl(context: McpToolContext, name: string): string {
  return pageUrl(context, `/character/${encodeURIComponent(name)}`);
}

function sliceRows(rows: Row[], limit: number | undefined): Row[] {
  return rows.slice(0, limit ?? MCP_LIMIT_DEFAULT);
}

function listOutput(context: McpToolContext, path: string, key: string, rows: Row[], limit?: number) {
  const page = sliceRows(rows, limit);
  return {
    output: {
      [key]: page,
      total_available: rows.length,
      returned: page.length,
      url: pageUrl(context, path),
    },
    resultCount: page.length,
  };
}

const RANKING_BOARDS = [
  'gold',
  'playtime',
  'mount',
  'honor',
  'kills',
  'deaths',
  'monster_kills',
  'critter_kills',
  'flight_paths',
  'healing_potions',
  'dungeon_5',
  'raid_10',
  'raid_25',
  'reputation',
  'quest',
  'legendary',
  'rare_items',
  'today_kills',
  'achievement',
] as const;

type RankingBoard = (typeof RANKING_BOARDS)[number];

const RANKING_BOARDS_META: Record<RankingBoard, { label: string; fetch: () => Promise<unknown[]> }> = {
  gold: { label: '金币总资产', fetch: () => ranking.getGoldRanking() },
  playtime: { label: '游戏时长', fetch: () => ranking.getPlaytimeRanking() },
  mount: { label: '坐骑收集数量', fetch: () => ranking.getMountRanking() },
  honor: { label: '荣誉点数', fetch: () => ranking.getHonorRanking() },
  kills: { label: '击杀敌对玩家数', fetch: () => ranking.getKillsRanking() },
  deaths: { label: '死亡次数', fetch: () => ranking.getDeathRanking() },
  monster_kills: { label: '击杀怪物数', fetch: () => ranking.getMonsterKillRanking() },
  critter_kills: { label: '击杀小动物数', fetch: () => ranking.getCritterKillRanking() },
  flight_paths: { label: '飞行点解锁数', fetch: () => ranking.getFlightPathRanking() },
  healing_potions: { label: '使用治疗药水数', fetch: () => ranking.getHealingPotionRanking() },
  dungeon_5: { label: '5 人副本完成数', fetch: () => ranking.getDungeon5Ranking() },
  raid_10: { label: '10 人团队副本完成数', fetch: () => ranking.getRaid10Ranking() },
  raid_25: { label: '25 人团队副本完成数', fetch: () => ranking.getRaid25Ranking() },
  reputation: { label: '声望(总声望点 / 崇声望数)', fetch: () => ranking.getReputationRanking() },
  quest: { label: '任务完成数', fetch: () => ranking.getQuestRanking() },
  legendary: { label: '传说(橙色)物品数量', fetch: () => ranking.getLegendaryRanking() },
  rare_items: { label: '稀有物品数量', fetch: () => ranking.getRareItemRanking() },
  today_kills: { label: '今日击杀敌对玩家数', fetch: () => ranking.getTodayKillsRanking() },
  achievement: { label: '成就点数', fetch: () => ranking.getAchievementRanking() },
};

const RANKING_BOARD_VALUES = RANKING_BOARDS.join(' / ');

const getOnlineCountTool = defineTool({
  name: 'get_online_count',
  title: '在线人数',
  description: '当前在线玩家总数及联盟 / 部落分布(约每 60 秒刷新)。',
  inputSchema: {},
  execute: async (_input, context) => {
    const counts = await online.getOnlineCount();
    return {
      output: { ...counts, url: pageUrl(context, '/online') },
      resultCount: null,
    };
  },
});

const listOnlinePlayersTool = defineTool({
  name: 'list_online_players',
  title: '在线玩家列表',
  description:
    '当前在线玩家列表(约每 60 秒刷新),含角色名 / 等级 / 职业 / 种族 / 阵营;IP 已脱敏。',
  inputSchema: {
    side: z.enum(['alliance', 'horde']).optional().describe('按阵营过滤,不传 = 全部'),
    limit: limitField,
  },
  execute: async (input, context) => {
    let rows = (await online.getOnlinePlayers()) as Row[];
    if (input.side) {
      const sideValue = input.side === 'horde' ? 1 : 0;
      rows = rows.filter((row) => row.side === sideValue);
    }
    const decorated = rows.map(decoratePlayer);
    return listOutput(context, '/online', 'players', decorated, input.limit);
  },
});

const getRankingTool = defineTool({
  name: 'get_ranking',
  title: '排行榜',
  description: `按榜单读取全服玩家排行(约每 5 分钟刷新;legendary / rare_items 每天刷新)。board 可选:${RANKING_BOARD_VALUES}。返回按名次排列的玩家行。`,
  inputSchema: {
    board: z.enum(RANKING_BOARDS).describe('榜单 key'),
    limit: limitField,
  },
  execute: async (input, context) => {
    const meta = RANKING_BOARDS_META[input.board];
    const rows = ((await meta.fetch()) as Row[]).map(decoratePlayer);
    const page = sliceRows(rows, input.limit);
    return {
      output: {
        board: input.board,
        label: meta.label,
        players: page,
        total_available: rows.length,
        returned: page.length,
        url: pageUrl(context, '/ranking'),
      },
      resultCount: page.length,
    };
  },
});

const listHardcoreCompletedTool = defineTool({
  name: 'list_hardcore_completed',
  title: '硬核通关榜',
  description: '硬核模式指定等级(60 / 70 / 80)的通关角色榜(约每 30 分钟刷新),含通关用时。',
  inputSchema: {
    level: z.union([z.literal(60), z.literal(70), z.literal(80)]).describe('通关等级'),
    limit: limitField,
  },
  execute: async (input, context) => {
    const rows = ((await hardcore.getCompleted(input.level)) as Row[]).map(decoratePlayer);
    return listOutput(context, '/hardcore', 'players', rows, input.limit);
  },
});

const listHardcoreFailTool = defineTool({
  name: 'list_hardcore_fail',
  title: '硬核死亡榜',
  description: '硬核模式已死亡(挑战失败)的角色榜(约每 30 分钟刷新),含等级与用时。',
  inputSchema: { limit: limitField },
  execute: async (input, context) => {
    const rows = ((await hardcore.getFail()) as Row[]).map(decoratePlayer);
    return listOutput(context, '/hardcore', 'players', rows, input.limit);
  },
});

const listHardcoreIncompleteTool = defineTool({
  name: 'list_hardcore_incomplete',
  title: '硬核进行中',
  description: '硬核模式仍在进行中的角色榜(约每 30 分钟刷新)。',
  inputSchema: { limit: limitField },
  execute: async (input, context) => {
    const rows = ((await hardcore.getIncomplete()) as Row[]).map(decoratePlayer);
    return listOutput(context, '/hardcore', 'players', rows, input.limit);
  },
});

const getCharacterTool = defineTool({
  name: 'get_character',
  title: '角色信息',
  description:
    '按角色名查询基础信息:等级 / 职业 / 种族 / 阵营 / 公会 / 游戏时长 / 荣誉 / 击杀 / 任务与成就完成数等(约每 5 分钟刷新)。found=false 表示未找到该角色。',
  inputSchema: { name: characterNameField },
  execute: async (input, context) => {
    const info = await character.getCharacterInfo(input.name);
    if (!info) {
      return {
        output: { found: false, name: input.name, hint: '未找到该角色,请确认角色名(区分大小写)' },
        resultCount: null,
      };
    }
    const row = decoratePlayer(info as Row);
    return {
      output: { found: true, ...row, url: characterUrl(context, input.name) },
      resultCount: null,
    };
  },
});

const listCharacterItemsTool = defineTool({
  name: 'list_character_items',
  title: '角色装备',
  description: '按角色名查询当前装备(约每 5 分钟刷新):槽位 / 物品名 / 物品 ID / 品质 / 图标。',
  inputSchema: { name: characterNameField },
  execute: async (input, context) => {
    const info = await character.getCharacterInfo(input.name);
    if (!info) {
      return {
        output: { found: false, name: input.name, hint: '未找到该角色,请确认角色名(区分大小写)' },
        resultCount: null,
      };
    }
    const items = ((await character.getCharacterItems(input.name)) as Row[]).map((item) => ({
      slot: item.slot,
      name: item.name,
      item_entry: item.item_entry,
      quality: item.quality,
      quality_name: QUALITY_NAMES[Number(item.quality)] ?? null,
      icon: item.icon,
    }));
    return {
      output: { found: true, name: input.name, items, url: characterUrl(context, input.name) },
      resultCount: items.length,
    };
  },
});

const listRecentAchievementsTool = defineTool({
  name: 'list_recent_achievements',
  title: '最近成就',
  description: '全服最近获得的成就(约每 5 分钟刷新):角色 / 成就描述 / 获得时间。',
  inputSchema: { limit: limitField },
  execute: async (input, context) => {
    const rows = ((await achievement.getRecent()) as Row[]).map(decoratePlayer);
    return listOutput(context, '/achievement', 'achievements', rows, input.limit);
  },
});

const listBossFirstKillsTool = defineTool({
  name: 'list_boss_first_kills',
  title: '首领首杀',
  description: '各首领的全服首杀记录(约每 30 分钟刷新):首领名 / 首杀时间(北京时间)/ 参与玩家 / 累计击杀次数。',
  inputSchema: { limit: limitField },
  execute: async (input, context) => {
    const rows = (await encounter.getFirstKills()) as unknown as Row[];
    return listOutput(context, '/encounter', 'bosses', rows, input.limit);
  },
});

const listAuctionsTool = defineTool({
  name: 'list_auctions',
  title: '拍卖行',
  description:
    '拍卖行当前挂单(约每 60 秒刷新):物品名 / 品质 / 卖家 / 起拍价 / 当前价 / 一口价 / 剩余时间。价格字段为铜币原值,*_str 为可读金额。',
  inputSchema: {
    query: z.string().max(50).optional().describe('物品名称关键字(不区分大小写)过滤'),
    limit: limitField,
  },
  execute: async (input, context) => {
    let rows = (await auction.getAuctionList()) as Row[];
    if (input.query) {
      const q = input.query.toLowerCase();
      rows = rows.filter((row) => String(row.item_name ?? '').toLowerCase().includes(q));
    }
    const now = Math.floor(Date.now() / 1000);
    const mapped = rows.map((row) => ({
      item_name: row.item_name,
      item_entry: row.item_entry,
      quality: row.quality,
      quality_name: QUALITY_NAMES[Number(row.quality)] ?? null,
      owner_name: row.owner_name,
      start_bid: row.start_bid,
      start_bid_str: formatGold(Number(row.start_bid) || 0),
      last_bid: row.last_bid,
      last_bid_str: formatGold(Number(row.last_bid) || 0),
      buyout_price: row.buyout_price,
      buyout_price_str: formatGold(Number(row.buyout_price) || 0),
      expire_in: formatRemaining(Number(row.expire_time) || 0, now),
    }));
    return listOutput(context, '/auction', 'auctions', mapped, input.limit);
  },
});

const getServerStatusTool = defineTool({
  name: 'get_server_status',
  title: '服务器状态',
  description: '服务器运行状态:是否在线 / 已运行时长 / 在线上限(约每 60 秒刷新)。',
  inputSchema: {},
  execute: async (_input, context) => {
    const status = await playermap.getServerStatus();
    return {
      output: {
        online: status.online,
        uptime_seconds: status.uptime,
        uptime_str: formatTotalTime(status.uptime),
        max_players: status.maxPlayers,
        url: pageUrl(context, '/playermap'),
      },
      resultCount: null,
    };
  },
});

function formatRemaining(expireAt: number, now: number): string {
  const diff = expireAt - now;
  if (diff <= 0) return '已结束';
  const days = Math.floor(diff / 86400);
  const hours = Math.floor((diff % 86400) / 3600);
  const minutes = Math.floor((diff % 3600) / 60);
  if (days > 0) return `${days}天${hours}小时`;
  if (hours > 0) return `${hours}小时${minutes}分钟`;
  return `${minutes}分钟`;
}

export const MCP_TOOLS: readonly AnyMcpToolDefinition[] = [
  getOnlineCountTool,
  listOnlinePlayersTool,
  getRankingTool,
  listHardcoreCompletedTool,
  listHardcoreFailTool,
  listHardcoreIncompleteTool,
  getCharacterTool,
  listCharacterItemsTool,
  listRecentAchievementsTool,
  listBossFirstKillsTool,
  listAuctionsTool,
  getServerStatusTool,
];

export const MCP_TOOL_BY_NAME: ReadonlyMap<string, AnyMcpToolDefinition> = new Map(
  MCP_TOOLS.map((tool) => [tool.name, tool]),
);

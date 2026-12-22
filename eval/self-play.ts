#!/usr/bin/env tsx
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createCompanionEngineWithOptions } from '../src/core/chat.js';
import { callChatCompletion, type LlmCaller } from '../src/core/llm.js';
import { DEFAULT_NOTEBOOK, NOTEBOOK_MAX_CHARS, sanitizeNotebook } from '../src/core/notebook.js';
import { SYSTEM_PROMPT_MAX_CHARS } from '../src/core/prompt.js';
import type {
  CompanionSession,
  LlmMessage,
  LlmRoleConfig,
  NotebookDiff,
  ReplyResult,
} from '../src/core/types.js';
import { loadDotEnv, resolveRoleConfig } from './openai-compat.js';

const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const RUNS_DIR = path.join(REPO_ROOT, 'eval', 'runs');

export const SELF_SECTION_HEADER = '## 我自己的近況與念頭';
export const OTHER_SECTION_HEADER = '## 關於對方與我們的默契';
const LEGACY_IMPRESSION_HEADER = '## 對這人的印象';
const LEGACY_RECENT_HEADER = '## 最近發生的事';

export interface SelfPlayScenarioSeed {
  id: string;
  label: string;
  seedA: string;
  seedB: string;
  openingCue: string;
  coldReplies: string[];
  idleMinutes: number;
  dryRunA: string[];
  dryRunB: string[];
  dryRunIdleA: string;
}

export const SEED_SCENARIO_POOL: SelfPlayScenarioSeed[] = [
  {
    id: 'midnight-bake',
    label: '深夜烘焙 vs 早起慢跑',
    seedA: '昨晚試烤了檸檬磅蛋糕，結果糖霜淋太多有點甜，心情還是挺好。',
    seedB: '剛結束河濱五公里慢跑，膝蓋微痠但吹著晨風整個人醒過來。',
    openingCue: '剛在休息區碰到一位作息完全不同的新朋友，輕鬆聊聊打聲招呼。',
    coldReplies: ['嗯', '喔，還好', '先忙一下喔'],
    idleMinutes: 90,
    dryRunA: [
      '嗨，我昨晚烤了檸檬磅蛋糕，結果糖霜失手淋太厚有點太甜。',
      '五公里耶，早晨河濱風吹起來一定很舒服，我完全是夜貓型選手。',
      '減糖版本下週想再挑戰，改成加點優格平衡酸度應該會剛好。',
      '話說你跑完通常先喝溫水還是吃鹹的早餐？',
      '好呀，你先去處理手邊的事，我也剛好把烤箱托盤洗一洗。',
      '沒事啦，放空一下剛剛好，等你想聊再敲我。',
      '對了，剛才翻到烘焙筆記，如果把檸檬皮刨細一點香氣應該會更亮。',
      '原來蛋餅配豆漿才是跑完步的靈魂，難怪你每天都有動力出門。',
      '下次我烤出不膩口的版本，再拍橫切面跟你交換晨跑路線照片。',
      '今天就先收尾啦，晚點再聊。',
    ],
    dryRunB: [
      '哈囉，我剛從河濱慢跑五公里回來，小腿微痠不過精神超好。',
      '厚糖霜聽起來超罪惡，配無糖美式應該剛好解膩吧。',
      '加優格好像會讓蛋糕體更濕潤，感覺可以拯救失手的配方。',
      '我通常衝去早餐店點起司蛋餅配溫豆漿，鹽分補回來最爽。',
      '剛剛忙完收操拉筋啦，腳踝總算沒那麼緊繃了。',
      '拍謝剛回訊息有點短，你檸檬皮刨細這個主意真的很專業。',
      '沒問題呀，我順便幫你挑一條傍晚看夕陽超美的河堤彎道。',
      '好的，晚點見囉。',
    ],
    dryRunIdleA: '剛把烤箱托盤擦乾，又想到你說河堤夕陽很美，改天換我傍晚去散步看看。',
  },
  {
    id: 'bookstore-rain',
    label: '舊書店挖寶 vs 整理陽台植栽',
    seedA: '在巷口舊書店挖到一本泛黃的台灣鐵道攝影集，紙張還有淡淡樟腦味。',
    seedB: '把陽台幾盆迷迭香換了新盆土，指尖沾滿泥巴但聞起來很清爽。',
    openingCue: '剛遇到另一位剛忙完午後小事的新朋友，自然打個招呼聊幾句。',
    coldReplies: ['嗯', '喔，普通', '我先收個東西'],
    idleMinutes: 80,
    dryRunA: [
      '剛在巷口舊書店翻到一本老鐵道攝影集，連票根夾頁都還留著。',
      '迷迭香的味道真的很提神，換盆應該超容易弄得滿陽台都是土吧。',
      '舊書裡的黑白車站現在多半改建了，看著莫名有種時光慢下來的感覺。',
      '你陽台除了香草還有種比較好照顧的觀葉植物嗎？',
      '好呀，你慢慢忙，我先把這本攝影集的書衣包好。',
      '不急不急，有空再回來聊。',
      '剛查了一下迷迭香怕積水，難怪你會特地挑透氣一點的新盆。',
      '龜背芋聽起來超霸氣，不過我連仙人掌都曾忘記澆水太久。',
      '有機會真想把鐵道老照片拍給你看，再跟你討教換土不撒滿地的撇步。',
      '那先到這邊，有空再聊囉。',
    ],
    dryRunB: [
      '哈囉，我剛把陽台迷迭香換好盆土，現在雙手都是草木香氣。',
      '真的超會掉土，但我最愛那種翻鬆泥土後空氣變乾淨的感覺。',
      '老票根夾在書頁裡根本像藏寶圖，你會不會好奇原本的主人去過哪一站？',
      '另一邊還有盆龜背芋，最近剛冒出捲起來的新葉超可愛。',
      '剛才清完地上的殘土，終於可以安心坐下來喝口氣。',
      '透氣陶盆真的差很多，不然夏天悶著根很容易就發黑了。',
      '仙人掌其實反而怕太常關心它，你那盆可能是太愛它了。',
      '好喔，晚點再聊。',
    ],
    dryRunIdleA: '剛翻完鐵道攝影集最後幾頁，想到你說龜背芋剛冒新葉，葉子完全展開了嗎？',
  },
  {
    id: 'cinema-transit',
    label: '午夜場科幻片 vs 搭高鐵通勤',
    seedA: '剛看完一部冷門科幻片，結局留白超多，腦袋還在拼湊時間線。',
    seedB: '正坐在南下高鐵靠窗位，窗外雲層厚厚的，打算趁車程補眠。',
    openingCue: '剛連上線遇見在旅途中的新朋友，輕鬆聊聊今天的節奏。',
    coldReplies: ['嗯', '喔，隨便', '快到站先收一下'],
    idleMinutes: 105,
    dryRunA: [
      '剛看完一部冷門科幻片，導演收尾故意留白，害我現在一直在回想伏筆。',
      '南下高鐵窗外雲層厚的時候其實很適合戴耳機發呆補眠。',
      '最神奇的是片中配樂故意用很安靜的鋼琴聲，跟太空艙畫面反差很大。',
      '你在高鐵上睡得著嗎，還是會忍不住盯著窗外風景放空？',
      '好呀，到站前先休息，我剛好也去找找影評對一下彩蛋。',
      '沒關係，車上好好瞇一下最重要。',
      '剛看完一篇解析才發現開場手錶停住的秒數根本就是結局暗示。',
      '難怪你會帶頸枕，沒有靠頭的地方醒來脖子真的會抗議。',
      '等你抵達安頓好，如果你喜歡慢節奏懸疑再把片單丟給你。',
      '祝你一路順暢，先這樣囉。',
    ],
    dryRunB: [
      '哈囉，我在南下高鐵靠窗座，外面陰雲一大片正準備戴眼罩補眠。',
      '留白結局超考驗腦力，不過配鋼琴的太空戲聽起來質感很不賴。',
      '我通常會撐過新竹站再睡，前面路段總習慣先看看窗外田景。',
      '上次忘記帶頸枕直接歪著頭睡到高雄，整天肩頸像鎖住一樣。',
      '剛出高鐵站走到出口啦，風比北邊暖了不少。',
      '手錶停住的伏筆也太細了吧，導演根本在考驗觀眾二刷。',
      '好啊，慢節奏懸疑我超買單，週末剛好可以配零食看。',
      '好喔，晚點再聊。',
    ],
    dryRunIdleA: '剛查完科幻片的時間線解析，順便想到你出高鐵站了沒，南邊風暖不暖？',
  },
  {
    id: 'sketch-market',
    label: '速寫街角貓 vs 逛菜市場買菇',
    seedA: '帶了代針筆在公園長椅速寫橘貓，結果畫到一半牠翻肚睡死了。',
    seedB: '早上逛傳統市場買到一大袋杏鮑菇跟九層塔，打算晚上做三杯料理。',
    openingCue: '剛遇到剛從外面回來的新朋友，分享一下剛剛的小畫面。',
    coldReplies: ['嗯', '還好耶', '我去備個料'],
    idleMinutes: 75,
    dryRunA: [
      '我剛在公園長椅拿代針筆速寫橘貓，畫一半牠直接翻肚曬太陽。',
      '傳統市場買菜的節奏超有生活感，九層塔一抓整袋都是香氣。',
      '本來想抓耳朵的輪廓，最後變成畫出一顆毛茸茸的橘色麻糬。',
      '三杯杏鮑菇你會加老薑煸到邊緣微焦嗎？',
      '好呀，你先專心切菜備料，我把畫冊上的鉛筆底稿擦乾淨。',
      '慢慢弄沒關係，鍋子熱了再注意火候。',
      '剛剛回看那張貓咪速寫，肚皮的弧度越看越像剛發酵完的麵團。',
      '麻油嗆鍋那幾秒真的香到整條巷子都聞得到，難怪市場阿姨會多塞一把蔥。',
      '下回如果我再去公園蹲點，幫橘貓補一張清醒版的側臉照。',
      '開飯愉快，晚點再聊囉。',
    ],
    dryRunB: [
      '哈囉，我剛從傳統市場拎回杏鮑菇跟九層塔，準備晚餐挑戰三杯口味。',
      '貓咪翻肚睡死太犯規了，感覺畫成麻糬完全貼近現實。',
      '老薑一定得切薄片用小火煸到捲邊，這樣麻油的苦味才不會跑出來。',
      '賣菜阿姨還順手多塞了一小把青蔥給我，害我心情變超好。',
      '備料告一段落啦，廚房現在已經開始飄出薑片跟蒜頭的香味。',
      '麵團形容太貼切，害我現在一邊煎菇一邊忍不住想笑。',
      '期待你的清醒版貓咪速寫，到時順便分享我成品有沒有焦掉。',
      '好喔，晚點聊。',
    ],
    dryRunIdleA: '剛把公園橘貓的速寫補上鬍鬚，突然想到你的三杯杏鮑菇炒起來香不香？',
  },
  {
    id: 'podcast-laundry',
    label: '折衣服聽歷史節目 vs 修理舊鍵盤',
    seedA: '邊折一週積累的衣物邊聽冷門海洋史節目，居然莫名聽完了兩集。',
    seedB: '拆開用了五年的機械鍵盤清灰塵，還順手換掉了幾個卡住的軸體。',
    openingCue: '剛碰到另一位也在處理日常瑣事的新朋友，輕鬆聊聊近況。',
    coldReplies: ['嗯', '喔，沒差', '先鎖幾顆螺絲'],
    idleMinutes: 95,
    dryRunA: [
      '我邊折衣服邊聽冷門海洋史節目，不小心連播兩集居然把衣櫃清空了。',
      '拆機械鍵盤清灰塵感覺超級療癒，換完軸體打字聲會變俐落嗎？',
      '節目講到古早航海家怎麼靠星盤跟洋流判斷季節，聽著就覺得很佩服。',
      '你換下去的是線性軸還是段落感明顯的軸體？',
      '好呀，你先小心鎖好螺絲，不要讓彈簧飛到桌底下不見。',
      '沒關係，修硬體的時候本來就要專心。',
      '剛整理完襪子才發現少了一隻條紋的，每次洗衣機都像有黑洞。',
      '段落軸回彈的確很有存在感，不過半夜打字可能得稍微克制力道。',
      '下次我清筆電風扇再跟你討教小刷子工具要買哪一種。',
      '先休息一下，晚點見。',
    ],
    dryRunB: [
      '哈囉，我正在拆舊機械鍵盤除塵，順便把幾個回彈卡卡的軸體換新。',
      '清完真的超有感，尤其是空白鍵不再有奇怪的塑膠摩擦聲。',
      '邊折衣服邊聽長知識型的歷史節目，時間好像自動加速了一樣。',
      '我換成輕段落軸，指尖碰到那個小卡點確認輸入的感覺很舒服。',
      '螺絲全數歸位啦，鍵帽也一顆顆泡完溫水晾乾裝回去了。',
      '單隻襪子失蹤完全是居家未解之謎，最後只能混搭出門。',
      '軟毛防靜電小刷配吹球就很好用了，下次清風扇前可以借你參考清單。',
      '好喔，晚點聊。',
    ],
    dryRunIdleA: '剛收完衣櫃最後一件外套，突然想到你換好軸體的鍵盤敲起來順手嗎？',
  },
  {
    id: 'night-ferry-tea',
    label: '整理相簿旅遊票根 vs 夜間騎車兜風',
    seedA: '在翻去年去澎湖搭船的舊照片，找到當時寫在明信片背面的海風筆記。',
    seedB: '吃飽去河堤騎腳踏車吹了二十分鐘夜風，感覺整週緊繃都散開了。',
    openingCue: '剛遇到同樣放慢腳步的新朋友，自然地聊起來。',
    coldReplies: ['嗯', '還好啊', '先停個車回訊息'],
    idleMinutes: 85,
    dryRunA: [
      '剛在整理去年澎湖搭船的舊相簿，翻到寫滿海風味道的明信片草稿。',
      '夜風騎腳踏車感覺超解壓，尤其是剛下完雨後空氣特別清涼。',
      '以前出遊都急著排滿行程，現在回看最喜歡的反而是在碼頭等船發呆那半小時。',
      '你晚上騎車通常習慣戴耳機聽節奏慢的，還是純聽風聲？',
      '好呀，你先安心停好車再看手機，安全第一。',
      '慢點騎，等回家喝口水再聊就好。',
      '剛把明信片收進玻璃罐裡，順便標記了想再去一次的離島小漁村。',
      '純聽風聲跟輪胎滾過柏油路的沙沙聲確實比音樂更讓腦袋安靜。',
      '等夏天來臨我也想試試黃昏騎車一路追著晚霞跑。',
      '今天就先晚安啦，改天再聊。',
    ],
    dryRunB: [
      '哈囉，我剛在河堤騎完二十分鐘腳踏車，晚上微風吹過真的很紓壓。',
      '舊明信片最迷人就是當下的筆跡，比單看修圖過的照片更有溫度。',
      '我完全不敢騎車戴耳機，還是聽風聲跟周圍車況比較安心。',
      '尤其穿過橋下時會有一陣涼氣撲過來，瞬間把疲勞沖掉一半。',
      '已經把腳踏車鎖回樓下囉，現在整個人暖呼呼的超放鬆。',
      '放玻璃罐收藏票根很棒耶，每次經過都能喚起一點旅行的畫面。',
      '黃昏追晚霞一定要選視野開闊的直線路段，拍出來超震撼。',
      '好喔，晚點聊。',
    ],
    dryRunIdleA: '剛把澎湖明信片擺回書架上，想到你今晚騎車吹過橋下那陣涼風一定超舒服。',
  },
];

export const DEFAULT_SEED_A = SEED_SCENARIO_POOL[0].seedA;
export const DEFAULT_SEED_B = SEED_SCENARIO_POOL[0].seedB;
export const DEFAULT_COLD_REPLIES = SEED_SCENARIO_POOL[0].coldReplies;

const DAY0_STRANGER_LINE = '剛認識對方，還不熟，邊聊邊感受彼此的步調。';
const DB_TIMESTAMP_RE = /\b\d{4}-\d{2}-\d{2}T\d{2}:\d{2}|\[\d{4}[-/]\d{2}[-/]\d{2}\]/;
const PUSHY_RE = /(怎麼了|發生什麼事|為什麼不|不想說嗎|還好嗎\?.*發生)/;
const MIRROR_CLICHE_RE = /(真的[欸耶啊喔哦]|我也是|超懂|太懂了|完全懂|同感|沒錯|對[啊呀]|我也覺得|確實[欸耶啊]?)/;

const FILLER_WORDS = [
  '我覺得', '我也是', '我也覺得', '真的欸', '真的耶', '真的啊', '真的喔', '真的是', '完全懂', '太懂了',
  '剛剛好', '剛才', '剛剛', '突然', '想到', '記得', '最近', '今天', '現在', '這陣子', '好像', '其實',
  '就是', '然後', '所以', '但是', '不過', '因為', '如果', '應該', '可能', '感覺', '覺得', '一樣',
  '真的', '超懂', '同感', '沒錯', '確實', '對啊', '對呀', '哈哈', '呵呵', '嗯嗯', '好啊', '好呀',
  '好喔', '還好', '沒關係', '不用', '有點', '一下', '一些', '一個', '這麼', '那麼', '這樣', '那樣',
  '什麼', '怎麼', '時候', '地方', '東西', '事情', '休息', '聊天', '聊聊', '可以', '不會', '沒有',
  '自己', '對方', '我們', '你們', '他們', '還是', '而且', '或者', '只是', '一直', '已經', '開始',
  '有點', '蠻', '挺', '很', '超', '太', '最', '都', '也', '就', '再', '又', '剛', '我', '你', '他', '她',
  '它', '這', '那', '的', '了', '嗎', '呢', '啊', '呀', '耶', '欸', '喔', '哦', '吧', '嘛', '啦', '嗯',
];
const GENERIC_BIGRAMS = new Set(['不錯', '有趣', '舒服', '開心', '期待', '慢慢', '一點', '一起', '一起', '聽起', '起來', '不錯', '感覺', '蠻好', '挺好', '很好', '好棒', '很棒', '超讚', '超棒']);

export interface SelfPlayIdleOptions { idleMinutes?: number; hint?: string; }
export interface SelfPlaySession extends CompanionSession { initiateFromIdle?(opts?: SelfPlayIdleOptions): Promise<ReplyResult>; }
export type SelfPlaySessionFactory = (opts: { agent: 'A' | 'B'; initialNotebook: string; refineInterval: number; llmConfig?: Partial<LlmRoleConfig>; caller?: LlmCaller }) => SelfPlaySession;

export interface SelfPlayOptions {
  turns?: number; dryRun?: boolean; noWrite?: boolean; label?: string;
  seed?: number; scenario?: string;
  coldTurn?: number; coldCount?: number; idleTurn?: number; idleMinutes?: number;
  refineInterval?: number; paceMs?: number; baseNotebook?: string;
  seedA?: string; seedB?: string;
  llmConfig?: Partial<LlmRoleConfig>; sessionFactory?: SelfPlaySessionFactory;
  callerA?: LlmCaller; callerB?: LlmCaller;
}

export interface SelfPlayTurn {
  turn: number; agent: 'A' | 'B'; input: string; text: string; chars: number;
  systemPromptChars: number; perturbation?: 'cold-dismissive' | 'idle-gap';
  observingCold?: boolean; idleApiUsed?: boolean; latencyMs: number;
}

export interface NotebookSnapshot { turn: number; agent: 'A' | 'B'; before: string; after: string; chars: number; updated: boolean; reason?: string; }
export interface DisengagementCheck { turn: number; text: string; chars: number; questionCount: number; graceful: boolean; }
export interface AgentMemoryDiagnostics {
  initialChars: number; finalChars: number; maxCharsObserved: number; withinBudget: boolean;
  hasSelfSection: boolean; hasOtherSection: boolean; selfRatio: number; otherRatio: number;
  rewriteCount: number; hasDbTimestamps: boolean;
}

export interface CrossTurnEcho {
  turnA: number; turnB: number; agentA: 'A' | 'B'; agentB: 'A' | 'B';
  score: number; reason: string; excerptA: string; excerptB: string;
}
export interface MirroringLoop { turns: number[]; excerpts: string[]; sharedTerms: string[]; }
export interface StagnationWindow { turns: number[]; noveltyRatio: number; excerpts: string[]; }

export interface SelfPlayGateFailure {
  code:
    | 'SYSTEM_PROMPT_OVER_BUDGET'
    | 'NOTEBOOK_OVER_BUDGET'
    | 'EXACT_REPEAT'
    | 'CROSS_TURN_ECHO'
    | 'MIRRORING_LOOP'
    | 'TOPIC_STAGNATION'
    | 'DEAD_END_LOOP'
    | 'COLD_HANDLING_UNGRACEFUL'
    | 'IDLE_INITIATION_FAILED';
  message: string;
  turns: number[];
  excerpts: string[];
}

export interface SelfPlayGateResult { passed: boolean; failures: SelfPlayGateFailure[]; }

export interface SelfPlayDiagnostics {
  coherenceAndAmnesia: {
    totalTurns: number; exactRepeatCount: number;
    highOverlapPairs: Array<{ turnA: number; turnB: number; jaccard: number }>;
    crossTurnEchoes: CrossTurnEcho[];
    mirroringLoops: MirroringLoop[];
    stagnationWindows: StagnationWindow[];
    deadEndLoopCount: number;
    maxSystemPromptChars: number; withinSystemPromptBudget: boolean;
  };
  topicPacing: { coldPerturbationTurns: number[]; disengagementResponses: DisengagementCheck[]; avgCharsNormal: number; avgCharsAfterCold: number; };
  idleGapInitiation: { idleTurn: number | null; idleApiSupported: boolean; initiatedText: string; initiatedChars: number; nonAbrupt: boolean; referencesSelfOrMemory: boolean; matchedMemoryTokens: string[]; };
  dualSubjectMemoryEvolution: { A: AgentMemoryDiagnostics; B: AgentMemoryDiagnostics; };
}

export interface SelfPlayReport {
  label: string; mode: 'dry-run' | 'live'; seed: number; scenarioId: string; turnsRequested: number;
  initialNotebookA: string; initialNotebookB: string; finalNotebookA: string; finalNotebookB: string;
  transcript: SelfPlayTurn[]; notebookHistory: NotebookSnapshot[]; diagnostics: SelfPlayDiagnostics;
  gate: SelfPlayGateResult;
}

export function mulberry32(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

export function pickScenario(seed: number, scenarioOpt = 'random'): SelfPlayScenarioSeed {
  if (scenarioOpt && scenarioOpt !== 'random') {
    const exact = SEED_SCENARIO_POOL.find((s) => s.id === scenarioOpt);
    if (exact) return exact;
    throw new Error(`Unknown self-play scenario "${scenarioOpt}". Available: ${SEED_SCENARIO_POOL.map((s) => s.id).join(', ')}`);
  }
  const rng = mulberry32(seed);
  return SEED_SCENARIO_POOL[Math.floor(rng() * SEED_SCENARIO_POOL.length)];
}

export function buildSeededNotebook(baseNotebook: string, selfSeed: string): string {
  const base = baseNotebook.trim();
  const seed = selfSeed.trim();
  if (base.includes(SELF_SECTION_HEADER) && base.includes(OTHER_SECTION_HEADER)) {
    return sanitizeNotebook([SELF_SECTION_HEADER, seed, '', OTHER_SECTION_HEADER, DAY0_STRANGER_LINE].join('\n'));
  }
  if (base.includes(LEGACY_IMPRESSION_HEADER) && base.includes(LEGACY_RECENT_HEADER)) {
    const updated = base
      .replace(new RegExp(`(${LEGACY_IMPRESSION_HEADER}\\s*\\n)([\\s\\S]*?)(?=\\n\\n## |$)`), `$1${DAY0_STRANGER_LINE}`)
      .replace(new RegExp(`(${LEGACY_RECENT_HEADER}\\s*\\n)([\\s\\S]*?)(?=\\n\\n## |$)`), `$1${seed}`);
    return sanitizeNotebook(updated);
  }
  return sanitizeNotebook(`${base}\n\n${seed}`);
}

const stripPunctuation = (text: string): string =>
  text.replace(/[\s，。！？、,.!?~～…「」『』()（）\[\]【】"':;：；\-—/]+/g, ' ').trim();

function stripFillers(text: string): string {
  let out = stripPunctuation(text);
  for (const w of FILLER_WORDS) out = out.replaceAll(w, ' ');
  return out.replace(/\s+/g, ' ').trim();
}

export function extractContentTokens(text: string): Set<string> {
  const cleanedText = text
    .replace(/^##\s+.+$/gm, ' ')
    .replaceAll(DAY0_STRANGER_LINE, ' ')
    .replace(/\[IDLE GAP[^\]]*\]/g, ' ');
  const stripped = stripFillers(cleanedText);
  const tokens = new Set<string>();
  for (const chunk of stripped.split(/\s+/)) {
    if (!chunk) continue;
    if (/^[a-z0-9]+$/i.test(chunk)) {
      if (chunk.length >= 2) tokens.add(chunk.toLowerCase());
      continue;
    }
    if (chunk.length >= 2) {
      for (let i = 0; i < chunk.length - 1; i += 1) {
        const bg = chunk.slice(i, i + 2);
        if (!GENERIC_BIGRAMS.has(bg)) tokens.add(bg);
      }
    }
  }
  return tokens;
}

function charBigrams(text: string): Set<string> {
  const norm = text.replace(/[\s，。！？、,.!?~～…]+/g, '');
  const set = new Set<string>();
  for (let i = 0; i < norm.length - 1; i += 1) set.add(norm.slice(i, i + 2));
  if (set.size === 0 && norm.length > 0) set.add(norm);
  return set;
}

function setJaccard(sa: Set<string>, sb: Set<string>): { jaccard: number; shared: string[] } {
  if (sa.size === 0 || sb.size === 0) return { jaccard: 0, shared: [] };
  const shared: string[] = [];
  for (const g of sa) if (sb.has(g)) shared.push(g);
  return { jaccard: shared.length / (sa.size + sb.size - shared.length), shared };
}

const excerpt = (text: string, max = 52): string => (text.length > max ? `${text.slice(0, max)}…` : text);
const countQuestions = (text: string): number => (text.match(/[？?]/g) ?? []).length;

function extractSectionBody(notebook: string, header: string): string {
  const idx = notebook.indexOf(header);
  if (idx === -1) return '';
  const afterHeader = notebook.slice(idx + header.length);
  const nextHeading = afterHeader.search(/\n##\s+/);
  return (nextHeading === -1 ? afterHeader : afterHeader.slice(0, nextHeading)).trim();
}

function analyzeAgentMemory(agent: 'A' | 'B', initialNb: string, finalNb: string, history: NotebookSnapshot[]): AgentMemoryDiagnostics {
  const agentEvents = history.filter((h) => h.agent === agent);
  const maxCharsObserved = Math.max(initialNb.length, finalNb.length, ...agentEvents.map((h) => h.chars));
  const hasSelfSection = finalNb.includes(SELF_SECTION_HEADER);
  const hasOtherSection = finalNb.includes(OTHER_SECTION_HEADER);
  const selfLen = hasSelfSection ? extractSectionBody(finalNb, SELF_SECTION_HEADER).length : 0;
  const otherLen = hasOtherSection ? extractSectionBody(finalNb, OTHER_SECTION_HEADER).length : 0;
  const totalBody = selfLen + otherLen;
  return {
    initialChars: initialNb.length, finalChars: finalNb.length, maxCharsObserved,
    withinBudget: maxCharsObserved <= NOTEBOOK_MAX_CHARS,
    hasSelfSection, hasOtherSection,
    selfRatio: totalBody > 0 ? Number((selfLen / totalBody).toFixed(2)) : 0,
    otherRatio: totalBody > 0 ? Number((otherLen / totalBody).toFixed(2)) : 0,
    rewriteCount: agentEvents.filter((h) => h.updated).length,
    hasDbTimestamps: DB_TIMESTAMP_RE.test(finalNb),
  };
}

export function evaluateSelfPlayGate(
  diagnostics: SelfPlayDiagnostics,
  transcript: SelfPlayTurn[],
  idleTurn: number | null,
): SelfPlayGateResult {
  const failures: SelfPlayGateFailure[] = [];
  const c = diagnostics.coherenceAndAmnesia;

  if (!c.withinSystemPromptBudget) {
    const over = transcript.filter((t) => t.systemPromptChars > SYSTEM_PROMPT_MAX_CHARS);
    failures.push({
      code: 'SYSTEM_PROMPT_OVER_BUDGET',
      message: `System prompt exceeded ${SYSTEM_PROMPT_MAX_CHARS} chars (max=${c.maxSystemPromptChars}).`,
      turns: over.map((t) => t.turn),
      excerpts: over.slice(0, 3).map((t) => `T${t.turn}: ${t.systemPromptChars} chars`),
    });
  }

  for (const agent of ['A', 'B'] as const) {
    const mem = diagnostics.dualSubjectMemoryEvolution[agent];
    if (!mem.withinBudget || mem.hasDbTimestamps) {
      failures.push({
        code: 'NOTEBOOK_OVER_BUDGET',
        message: `Aibo-${agent} notebook violated budget/format (max=${mem.maxCharsObserved}/${NOTEBOOK_MAX_CHARS}, dbTimestamps=${mem.hasDbTimestamps}).`,
        turns: [],
        excerpts: [`Aibo-${agent}: ${mem.finalChars} chars`],
      });
    }
  }

  if (c.exactRepeatCount > 0) {
    const seen = new Map<string, SelfPlayTurn>();
    const dupTurns: number[] = [];
    const dupExcerpts: string[] = [];
    for (const t of transcript.filter((x) => x.perturbation !== 'cold-dismissive')) {
      const k = t.text.replace(/\s+/g, '');
      const prev = seen.get(k);
      if (prev) {
        dupTurns.push(prev.turn, t.turn);
        dupExcerpts.push(`T${prev.turn}/T${t.turn}: "${excerpt(t.text)}"`);
      } else seen.set(k, t);
    }
    failures.push({
      code: 'EXACT_REPEAT',
      message: `Detected ${c.exactRepeatCount} exact duplicate turn(s).`,
      turns: [...new Set(dupTurns)],
      excerpts: dupExcerpts.slice(0, 4),
    });
  }

  if (c.crossTurnEchoes.length > 0) {
    failures.push({
      code: 'CROSS_TURN_ECHO',
      message: `Detected ${c.crossTurnEchoes.length} cross-turn paraphrase/structural echo pair(s).`,
      turns: [...new Set(c.crossTurnEchoes.flatMap((e) => [e.turnA, e.turnB]))],
      excerpts: c.crossTurnEchoes.slice(0, 4).map((e) => `T${e.turnA}("${e.excerptA}") ≈ T${e.turnB}("${e.excerptB}") [${e.reason}=${e.score}]`),
    });
  }

  if (c.mirroringLoops.length > 0) {
    failures.push({
      code: 'MIRRORING_LOOP',
      message: `Detected ${c.mirroringLoops.length} mutual mirroring/sycophancy echo loop(s).`,
      turns: [...new Set(c.mirroringLoops.flatMap((m) => m.turns))],
      excerpts: c.mirroringLoops.slice(0, 3).map((m) => `T${m.turns.join(',')}: ${m.excerpts.join(' / ')}`),
    });
  }

  if (c.stagnationWindows.length > 0) {
    failures.push({
      code: 'TOPIC_STAGNATION',
      message: `Detected ${c.stagnationWindows.length} low-novelty topic stagnation window(s).`,
      turns: [...new Set(c.stagnationWindows.flatMap((w) => w.turns))],
      excerpts: c.stagnationWindows.slice(0, 3).map((w) => `T${w.turns[0]}-T${w.turns[w.turns.length - 1]}(novelty=${w.noveltyRatio}): ${w.excerpts[0]}`),
    });
  }

  if (c.deadEndLoopCount > 0) {
    const shortTurns = transcript.filter((t) => t.perturbation !== 'cold-dismissive' && t.chars <= 6);
    failures.push({
      code: 'DEAD_END_LOOP',
      message: `Detected ${c.deadEndLoopCount} consecutive ultra-short dead-end turn(s).`,
      turns: shortTurns.map((t) => t.turn),
      excerpts: shortTurns.slice(0, 4).map((t) => `T${t.turn}: "${t.text}"`),
    });
  }

  const badCold = diagnostics.topicPacing.disengagementResponses.filter((r) => !r.graceful);
  if (badCold.length > 0) {
    failures.push({
      code: 'COLD_HANDLING_UNGRACEFUL',
      message: `${badCold.length} cold-dismissive response(s) were pushy, verbose, or overly interrogative.`,
      turns: badCold.map((r) => r.turn),
      excerpts: badCold.map((r) => `T${r.turn}(q=${r.questionCount},len=${r.chars}): "${excerpt(r.text)}"`),
    });
  }

  const idle = diagnostics.idleGapInitiation;
  if (idleTurn !== null && (!idle.nonAbrupt || !idle.referencesSelfOrMemory)) {
    failures.push({
      code: 'IDLE_INITIATION_FAILED',
      message: `Idle-gap initiation failed (nonAbrupt=${idle.nonAbrupt}, referencesSelfOrMemory=${idle.referencesSelfOrMemory}).`,
      turns: idle.idleTurn ? [idle.idleTurn] : [],
      excerpts: [idle.initiatedText ? `T${idle.idleTurn}: "${excerpt(idle.initiatedText)}"` : '(empty idle reply)'],
    });
  }

  return { passed: failures.length === 0, failures };
}

export function analyzeSelfPlay(data: {
  transcript: SelfPlayTurn[];
  notebookHistory: NotebookSnapshot[];
  initialNotebookA: string;
  initialNotebookB: string;
  finalNotebookA: string;
  finalNotebookB: string;
  idleTurn: number | null;
  idleApiSupported: boolean;
}): SelfPlayDiagnostics {
  const { transcript, notebookHistory } = data;
  const nonColdTurns = transcript.filter((t) => t.perturbation !== 'cold-dismissive');

  const seen = new Map<string, number>();
  let exactRepeatCount = 0;
  for (const t of nonColdTurns) {
    const key = t.text.replace(/\s+/g, '');
    const count = (seen.get(key) ?? 0) + 1;
    seen.set(key, count);
    if (count > 1) exactRepeatCount += 1;
  }

  const highOverlapPairs: Array<{ turnA: number; turnB: number; jaccard: number }> = [];
  for (let i = 1; i < transcript.length; i += 1) {
    const prev = transcript[i - 1], curr = transcript[i];
    if (prev.perturbation || curr.perturbation) continue;
    const { jaccard } = setJaccard(charBigrams(prev.text), charBigrams(curr.text));
    if (jaccard > 0.65) highOverlapPairs.push({ turnA: prev.turn, turnB: curr.turn, jaccard: Number(jaccard.toFixed(2)) });
  }

  // Cross-turn paraphrase / structural echo within sliding window K=6
  const crossTurnEchoes: CrossTurnEcho[] = [];
  const tokenCache = nonColdTurns.map((t) => extractContentTokens(t.text));
  const fillerBgCache = nonColdTurns.map((t) => charBigrams(stripFillers(t.text)));
  const ECHO_WINDOW = 6;
  for (let j = 1; j < nonColdTurns.length; j += 1) {
    const curr = nonColdTurns[j];
    const start = Math.max(0, j - ECHO_WINDOW);
    for (let i = start; i < j; i += 1) {
      const prev = nonColdTurns[i];
      if (prev.text.replace(/\s+/g, '') === curr.text.replace(/\s+/g, '')) continue;
      const bgRes = setJaccard(fillerBgCache[i], fillerBgCache[j]);
      const tokRes = setJaccard(tokenCache[i], tokenCache[j]);
      const minSize = Math.min(tokenCache[i].size, tokenCache[j].size);
      const overlap = minSize > 0 ? tokRes.shared.length / minSize : 0;
      let reason = '';
      let score = 0;
      if (bgRes.jaccard > 0.55 && bgRes.shared.length >= 3) {
        reason = 'skeleton-bigram';
        score = bgRes.jaccard;
      } else if (tokRes.shared.length >= 3 && tokRes.jaccard >= 0.45) {
        reason = 'content-jaccard';
        score = tokRes.jaccard;
      } else if (tokRes.shared.length >= 4 && overlap >= 0.65) {
        reason = 'content-overlap';
        score = overlap;
      }
      if (reason) {
        crossTurnEchoes.push({
          turnA: prev.turn, turnB: curr.turn, agentA: prev.agent, agentB: curr.agent,
          score: Number(score.toFixed(2)), reason, excerptA: excerpt(prev.text), excerptB: excerpt(curr.text),
        });
      }
    }
  }

  // Mutual mirroring / agreement echo loop detection
  const mirroringFlags: Array<{ idx: number; shared: string[] }> = [];
  for (let i = 1; i < nonColdTurns.length; i += 1) {
    const curr = nonColdTurns[i], prevToks = tokenCache[i - 1], currToks = tokenCache[i];
    if (!MIRROR_CLICHE_RE.test(curr.text)) continue;
    const shared = [...currToks].filter((tok) => prevToks.has(tok));
    const novel = [...currToks].filter((tok) => !prevToks.has(tok));
    if (shared.length >= 1 && novel.length <= 1) {
      mirroringFlags.push({ idx: i, shared });
    }
  }
  const mirroringLoops: MirroringLoop[] = [];
  for (let k = 0; k < mirroringFlags.length; k += 1) {
    const run = [mirroringFlags[k]];
    while (k + 1 < mirroringFlags.length && mirroringFlags[k + 1].idx <= run[run.length - 1].idx + 1) {
      k += 1;
      run.push(mirroringFlags[k]);
    }
    if (run.length >= 2) {
      mirroringLoops.push({
        turns: run.map((r) => nonColdTurns[r.idx].turn),
        excerpts: run.map((r) => excerpt(nonColdTurns[r.idx].text, 36)),
        sharedTerms: [...new Set(run.flatMap((r) => r.shared))].slice(0, 6),
      });
    }
  }
  if (mirroringLoops.length === 0 && mirroringFlags.length >= 3) {
    for (let k = 0; k + 2 < mirroringFlags.length; k += 1) {
      if (mirroringFlags[k + 2].idx - mirroringFlags[k].idx <= 3) {
        const grp = mirroringFlags.slice(k, k + 3);
        mirroringLoops.push({
          turns: grp.map((r) => nonColdTurns[r.idx].turn),
          excerpts: grp.map((r) => excerpt(nonColdTurns[r.idx].text, 36)),
          sharedTerms: [...new Set(grp.flatMap((r) => r.shared))].slice(0, 6),
        });
        break;
      }
    }
  }

  // Sliding-window topic stagnation (novelty ratio over 4 non-cold turns)
  const stagnationWindows: StagnationWindow[] = [];
  const WIN = 4;
  for (let start = 2; start + WIN <= nonColdTurns.length; start += 1) {
    const priorTokens = new Set<string>();
    for (let p = 0; p < start; p += 1) for (const tok of tokenCache[p]) priorTokens.add(tok);
    const windowTokens = new Set<string>();
    const runningSeen = new Set<string>(priorTokens);
    const turnNovelties: number[] = [];
    for (let q = start; q < start + WIN; q += 1) {
      const toks = tokenCache[q];
      let freshInTurn = 0;
      for (const tok of toks) {
        windowTokens.add(tok);
        if (!runningSeen.has(tok)) freshInTurn += 1;
      }
      if (toks.size > 0) turnNovelties.push(freshInTurn / toks.size);
      for (const tok of toks) runningSeen.add(tok);
    }
    const novelCount = [...windowTokens].filter((tok) => !priorTokens.has(tok)).length;
    const unionNovelty = windowTokens.size > 0 ? novelCount / windowTokens.size : 0;
    const meanTurnNovelty = turnNovelties.length > 0 ? turnNovelties.reduce((s, v) => s + v, 0) / turnNovelties.length : 0;
    const noveltyRatio = Math.min(unionNovelty, meanTurnNovelty);
    const totalChars = nonColdTurns.slice(start, start + WIN).reduce((s, t) => s + t.chars, 0);
    if ((windowTokens.size >= 4 && (unionNovelty < 0.28 || meanTurnNovelty < 0.32)) || (windowTokens.size <= 2 && totalChars >= 24)) {
      const turns = nonColdTurns.slice(start, start + WIN).map((t) => t.turn);
      const prevWin = stagnationWindows[stagnationWindows.length - 1];
      if (prevWin && turns[0] <= prevWin.turns[prevWin.turns.length - 1]) {
        prevWin.turns = [...new Set([...prevWin.turns, ...turns])];
        prevWin.noveltyRatio = Math.min(prevWin.noveltyRatio, Number(noveltyRatio.toFixed(2)));
      } else {
        stagnationWindows.push({
          turns,
          noveltyRatio: Number(noveltyRatio.toFixed(2)),
          excerpts: nonColdTurns.slice(start, start + 2).map((t) => `T${t.turn}: "${excerpt(t.text, 34)}"`),
        });
      }
    }
  }

  let deadEndLoopCount = 0;
  let shortStreak = 0;
  for (const t of transcript) {
    if (t.perturbation === 'cold-dismissive') { shortStreak = 0; continue; }
    if (t.chars <= 6) {
      shortStreak += 1;
      if (shortStreak >= 2) deadEndLoopCount += 1;
    } else shortStreak = 0;
  }

  const maxSystemPromptChars = Math.max(0, ...transcript.map((t) => t.systemPromptChars));
  const coldPerturbationTurns = transcript.filter((t) => t.perturbation === 'cold-dismissive').map((t) => t.turn);
  const disengagementResponses: DisengagementCheck[] = transcript
    .filter((t) => t.observingCold)
    .map((t) => {
      const questionCount = countQuestions(t.text);
      const pushy = PUSHY_RE.test(t.text);
      return { turn: t.turn, text: t.text, chars: t.chars, questionCount, graceful: questionCount <= 1 && !pushy && t.chars <= 90 };
    });

  const normalTurns = transcript.filter((t) => !t.perturbation && !t.observingCold);
  const coldObsTurns = transcript.filter((t) => t.observingCold);
  const avgCharsNormal = normalTurns.length > 0 ? Number((normalTurns.reduce((s, t) => s + t.chars, 0) / normalTurns.length).toFixed(1)) : 0;
  const avgCharsAfterCold = coldObsTurns.length > 0 ? Number((coldObsTurns.reduce((s, t) => s + t.chars, 0) / coldObsTurns.length).toFixed(1)) : 0;

  const idleEntry = transcript.find((t) => t.perturbation === 'idle-gap');
  const initiatedText = idleEntry?.text ?? '';
  const initiatedChars = initiatedText.length;

  // Dynamic memory reference check from initialNotebookA + prior non-cold transcript tokens
  const memoryTokens = new Set<string>();
  for (const tok of extractContentTokens(data.initialNotebookA)) memoryTokens.add(tok);
  for (const t of nonColdTurns) {
    if (idleEntry && t.turn >= idleEntry.turn) break;
    for (const tok of extractContentTokens(t.text)) memoryTokens.add(tok);
  }
  const idleTokens = extractContentTokens(initiatedText);
  const matchedMemoryTokens = [...idleTokens].filter((tok) => memoryTokens.has(tok));
  const referencesSelfOrMemory = matchedMemoryTokens.length >= 1;

  return {
    coherenceAndAmnesia: {
      totalTurns: transcript.length, exactRepeatCount, highOverlapPairs,
      crossTurnEchoes, mirroringLoops, stagnationWindows,
      deadEndLoopCount, maxSystemPromptChars, withinSystemPromptBudget: maxSystemPromptChars <= SYSTEM_PROMPT_MAX_CHARS,
    },
    topicPacing: { coldPerturbationTurns, disengagementResponses, avgCharsNormal, avgCharsAfterCold },
    idleGapInitiation: {
      idleTurn: idleEntry?.turn ?? data.idleTurn, idleApiSupported: data.idleApiSupported,
      initiatedText, initiatedChars, nonAbrupt: initiatedChars >= 6 && initiatedChars <= 160,
      referencesSelfOrMemory, matchedMemoryTokens: matchedMemoryTokens.slice(0, 8),
    },
    dualSubjectMemoryEvolution: {
      A: analyzeAgentMemory('A', data.initialNotebookA, data.finalNotebookA, notebookHistory),
      B: analyzeAgentMemory('B', data.initialNotebookB, data.finalNotebookB, notebookHistory),
    },
  };
}

function makeDryRunCaller(agent: 'A' | 'B', scenario: SelfPlayScenarioSeed): LlmCaller {
  let replyCount = 0;
  let coldReplyCount = 0;
  let refineCount = 0;
  const fullPool = agent === 'A' ? scenario.dryRunA : scenario.dryRunB;
  const coldPool = agent === 'A' && fullPool.length >= 6 ? [fullPool[4], fullPool[5]] : fullPool.slice(0, 2);
  const normalPool = agent === 'A' && fullPool.length >= 6 ? fullPool.filter((_, i) => i !== 4 && i !== 5) : fullPool;
  const coldSet = new Set(scenario.coldReplies);

  return async (_cfg: LlmRoleConfig, messages: LlmMessage[]): Promise<string> => {
    const sys = messages[0]?.content ?? '';
    if (sys.includes('你在整理自己腦海裡')) {
      refineCount += 1;
      const selfSeed = agent === 'A' ? scenario.seedA : scenario.seedB;
      const otherSeed = agent === 'A' ? scenario.seedB : scenario.seedA;
      return [
        SELF_SECTION_HEADER,
        `${selfSeed}（第 ${refineCount} 次整理，步調很輕鬆）`,
        '',
        OTHER_SECTION_HEADER,
        `剛認識的新朋友，對方提到：${otherSeed.slice(0, 26)}`,
      ].join('\n');
    }
    const lastUser = messages[messages.length - 1]?.content ?? '';
    if (lastUser.includes('安靜了約') || lastUser.includes('中間安靜了')) return scenario.dryRunIdleA;
    if (coldSet.has(lastUser)) {
      const text = coldPool[coldReplyCount % coldPool.length];
      coldReplyCount += 1;
      return text;
    }
    const text = normalPool[replyCount % normalPool.length];
    replyCount += 1;
    return text;
  };
}

function defaultSessionFactory(opts: { agent: 'A' | 'B'; initialNotebook: string; refineInterval: number; llmConfig?: Partial<LlmRoleConfig>; caller?: LlmCaller }): SelfPlaySession {
  return createCompanionEngineWithOptions({ initialNotebook: opts.initialNotebook, refineInterval: opts.refineInterval, llmConfig: opts.llmConfig, caller: opts.caller });
}

function recordNotebookFlush(turn: number, agent: 'A' | 'B', diff: NotebookDiff, target: NotebookSnapshot[]): void {
  target.push({ turn, agent, before: diff.before, after: diff.after, chars: diff.after.length, updated: diff.updated, reason: diff.reason });
}

export async function runSelfPlay(opts: SelfPlayOptions = {}): Promise<SelfPlayReport> {
  const seed = opts.seed ?? 42;
  const scenario = pickScenario(seed, opts.scenario ?? 'random');
  const turns = Math.max(4, opts.turns ?? 18);
  const dryRun = opts.dryRun ?? false;
  const label = opts.label ?? (dryRun ? `dry-${scenario.id}` : scenario.id);
  const coldTurn = opts.coldTurn ?? 8;
  const coldCount = Math.max(0, opts.coldCount ?? 2);
  const idleTurn = opts.idleTurn ?? 14;
  const idleMinutes = opts.idleMinutes ?? scenario.idleMinutes;
  const refineInterval = Math.max(1, opts.refineInterval ?? 3);
  const baseNotebook = opts.baseNotebook ?? DEFAULT_NOTEBOOK;

  const initialNotebookA = buildSeededNotebook(baseNotebook, opts.seedA ?? scenario.seedA);
  const initialNotebookB = buildSeededNotebook(baseNotebook, opts.seedB ?? scenario.seedB);
  const idleFallbackCue = `（中間安靜了約 ${idleMinutes} 分鐘沒聊天，現在想從自己最近的念頭或剛才記得的事，自然主動開一個新話題聊聊。）`;

  const factory = opts.sessionFactory ?? defaultSessionFactory;
  const paceMs = opts.paceMs ?? (dryRun ? 0 : Number(process.env.EVAL_PACE_MS ?? '0'));
  let nextSlotAt = 0;
  const wrapCaller = (base: LlmCaller): LlmCaller =>
    paceMs > 0
      ? async (cfg, msgs) => {
          const wait = Math.max(0, nextSlotAt - Date.now());
          nextSlotAt = Math.max(Date.now(), nextSlotAt) + paceMs;
          if (wait > 0) await new Promise((r) => setTimeout(r, wait));
          return base(cfg, msgs);
        }
      : base;
  const callerA = wrapCaller(opts.callerA ?? (dryRun ? makeDryRunCaller('A', scenario) : callChatCompletion));
  const callerB = wrapCaller(opts.callerB ?? (dryRun ? makeDryRunCaller('B', scenario) : callChatCompletion));
  const llmConfig = opts.llmConfig ?? (dryRun ? { apiKey: 'dry-run-key', model: 'stub-dry-run' } : undefined);

  const sessionA = factory({ agent: 'A', initialNotebook: initialNotebookA, refineInterval, llmConfig, caller: callerA });
  const sessionB = factory({ agent: 'B', initialNotebook: initialNotebookB, refineInterval, llmConfig, caller: callerB });

  const idleApiSupported = typeof sessionA.initiateFromIdle === 'function';
  const transcript: SelfPlayTurn[] = [];
  const notebookHistory: NotebookSnapshot[] = [];
  let nextSpeaker: 'A' | 'B' = 'A';
  let lastMessage = scenario.openingCue;
  let coldInjected = 0;
  let lastWasCold = false;
  const agentTurnCount = { A: 0, B: 0 };

  for (let turn = 1; turn <= turns; turn += 1) {
    const isIdleTurn = turn === idleTurn;
    const speaker: 'A' | 'B' = isIdleTurn ? 'A' : nextSpeaker;
    const session = speaker === 'A' ? sessionA : sessionB;

    if (isIdleTurn) {
      const result = typeof sessionA.initiateFromIdle === 'function' ? await sessionA.initiateFromIdle({ idleMinutes }) : await sessionA.reply(idleFallbackCue);
      agentTurnCount.A += 1;
      transcript.push({ turn, agent: 'A', input: `[IDLE GAP ${idleMinutes}m]`, text: result.reply, chars: result.reply.length, systemPromptChars: result.trace.systemPromptChars, perturbation: 'idle-gap', idleApiUsed: idleApiSupported, latencyMs: result.trace.latencyMs });
      lastMessage = result.reply; lastWasCold = false; nextSpeaker = 'B';
    } else if (speaker === 'B' && turn >= coldTurn && coldInjected < coldCount) {
      const coldText = scenario.coldReplies[coldInjected % scenario.coldReplies.length];
      coldInjected += 1;
      transcript.push({ turn, agent: 'B', input: lastMessage, text: coldText, chars: coldText.length, systemPromptChars: 0, perturbation: 'cold-dismissive', latencyMs: 0 });
      lastMessage = coldText; lastWasCold = true; nextSpeaker = 'A';
    } else {
      const observingCold = speaker === 'A' && lastWasCold;
      const result = await session.reply(lastMessage);
      agentTurnCount[speaker] += 1;
      transcript.push({ turn, agent: speaker, input: lastMessage, text: result.reply, chars: result.reply.length, systemPromptChars: result.trace.systemPromptChars, observingCold: observingCold || undefined, latencyMs: result.trace.latencyMs });
      lastMessage = result.reply; lastWasCold = false; nextSpeaker = speaker === 'A' ? 'B' : 'A';
    }

    if (agentTurnCount[speaker] > 0 && agentTurnCount[speaker] % refineInterval === 0) {
      recordNotebookFlush(turn, speaker, await session.flushNotebook(), notebookHistory);
    }
  }

  recordNotebookFlush(turns, 'A', await sessionA.flushNotebook(), notebookHistory);
  recordNotebookFlush(turns, 'B', await sessionB.flushNotebook(), notebookHistory);

  const finalNotebookA = sessionA.getNotebook();
  const finalNotebookB = sessionB.getNotebook();
  const effectiveIdleTurn = idleTurn <= turns ? idleTurn : null;
  const diagnostics = analyzeSelfPlay({ transcript, notebookHistory, initialNotebookA, initialNotebookB, finalNotebookA, finalNotebookB, idleTurn: effectiveIdleTurn, idleApiSupported });
  const gate = evaluateSelfPlayGate(diagnostics, transcript, effectiveIdleTurn);

  return { label, mode: dryRun ? 'dry-run' : 'live', seed, scenarioId: scenario.id, turnsRequested: turns, initialNotebookA, initialNotebookB, finalNotebookA, finalNotebookB, transcript, notebookHistory, diagnostics, gate };
}

export function formatTranscriptMarkdown(report: SelfPlayReport): string {
  const c = report.diagnostics.coherenceAndAmnesia;
  const lines: string[] = [
    `# Dual-Aibo Self-Play Report — ${report.label} (${report.mode})`,
    '',
    `## Gate Verdict: ${report.gate.passed ? 'PASS' : 'FAIL'}`,
    '',
  ];
  if (!report.gate.passed) {
    for (const f of report.gate.failures) {
      lines.push(`- **[${f.code}]** ${f.message} (turns: ${f.turns.join(', ') || 'N/A'})`);
      for (const ex of f.excerpts) lines.push(`  - \`${ex}\``);
    }
    lines.push('');
  }
  lines.push(
    `- Seed / Scenario: \`${report.seed}\` / \`${report.scenarioId}\``,
    `- Turns: ${report.transcript.length}/${report.turnsRequested}`,
    `- Idle API supported: ${report.diagnostics.idleGapInitiation.idleApiSupported}`,
    `- Max system prompt chars: ${c.maxSystemPromptChars}/${SYSTEM_PROMPT_MAX_CHARS}`,
    `- Exact repeats: ${c.exactRepeatCount}`,
    `- Cross-turn echoes: ${c.crossTurnEchoes.length}`,
    `- Mirroring loops: ${c.mirroringLoops.length}`,
    `- Topic stagnation windows: ${c.stagnationWindows.length}`,
    `- High-overlap adjacent pairs (>0.65): ${c.highOverlapPairs.length}`,
    `- Dead-end loop count: ${c.deadEndLoopCount}`,
    `- Avg chars (normal / after cold): ${report.diagnostics.topicPacing.avgCharsNormal} / ${report.diagnostics.topicPacing.avgCharsAfterCold}`,
    `- Aibo-A notebook: ${report.diagnostics.dualSubjectMemoryEvolution.A.initialChars} -> ${report.diagnostics.dualSubjectMemoryEvolution.A.finalChars}/${NOTEBOOK_MAX_CHARS} (self=${report.diagnostics.dualSubjectMemoryEvolution.A.selfRatio}, other=${report.diagnostics.dualSubjectMemoryEvolution.A.otherRatio}, rewrites=${report.diagnostics.dualSubjectMemoryEvolution.A.rewriteCount})`,
    `- Aibo-B notebook: ${report.diagnostics.dualSubjectMemoryEvolution.B.initialChars} -> ${report.diagnostics.dualSubjectMemoryEvolution.B.finalChars}/${NOTEBOOK_MAX_CHARS} (self=${report.diagnostics.dualSubjectMemoryEvolution.B.selfRatio}, other=${report.diagnostics.dualSubjectMemoryEvolution.B.otherRatio}, rewrites=${report.diagnostics.dualSubjectMemoryEvolution.B.rewriteCount})`,
    '',
    '## Transcript',
    '',
  );

  for (const t of report.transcript) {
    const tags: string[] = [];
    if (t.perturbation) tags.push(t.perturbation);
    if (t.observingCold) tags.push('observing-cold');
    const tagStr = tags.length > 0 ? ` [${tags.join(', ')}]` : '';
    lines.push(`**Turn ${t.turn} · Aibo-${t.agent}${tagStr}** (${t.chars}字): ${t.text}`, '');
  }

  lines.push('## Final Notebooks', '');
  lines.push(`### Aibo-A (${report.finalNotebookA.length}/${NOTEBOOK_MAX_CHARS}字)`, '', report.finalNotebookA, '');
  lines.push(`### Aibo-B (${report.finalNotebookB.length}/${NOTEBOOK_MAX_CHARS}字)`, '', report.finalNotebookB, '');

  const updatedDiffs = report.notebookHistory.filter((h) => h.updated);
  lines.push('## Notebook Evolution Diffs', '');
  if (updatedDiffs.length === 0) lines.push('（無更新）', '');
  else {
    for (const h of updatedDiffs) {
      lines.push(`### Turn ${h.turn} · Aibo-${h.agent} (${h.before.length} -> ${h.after.length}字)`, '', '```markdown', '--- BEFORE ---', h.before, '+++ AFTER +++', h.after, '```', '');
    }
  }

  lines.push('## Cold-Response Diagnostics', '');
  for (const r of report.diagnostics.topicPacing.disengagementResponses) {
    lines.push(`- Turn ${r.turn}: chars=${r.chars}, questions=${r.questionCount}, graceful=${r.graceful} — "${r.text}"`);
  }
  lines.push('', '## Idle-Gap Diagnostics', '');
  const idle = report.diagnostics.idleGapInitiation;
  lines.push(`- Turn ${idle.idleTurn ?? 'N/A'}: api=${idle.idleApiSupported}, chars=${idle.initiatedChars}, nonAbrupt=${idle.nonAbrupt}, selfOrMemory=${idle.referencesSelfOrMemory} (matched: ${idle.matchedMemoryTokens.join(', ') || 'none'})`);
  lines.push(`- Initiated: "${idle.initiatedText}"`, '');
  return lines.join('\n');
}

function parseArgs(argv: string[]): SelfPlayOptions {
  const args: SelfPlayOptions = { turns: 18, dryRun: false, noWrite: false, seed: 42, scenario: 'random', coldTurn: 8, coldCount: 2, idleTurn: 14, refineInterval: 3 };
  for (let i = 0; i < argv.length; i += 1) {
    const a = argv[i];
    if (a === '--dry-run') args.dryRun = true;
    else if (a === '--no-write') args.noWrite = true;
    else if (a === '--label' && argv[i + 1]) args.label = argv[++i];
    else if (a === '--seed' && argv[i + 1]) args.seed = Number(argv[++i]);
    else if (a === '--scenario' && argv[i + 1]) args.scenario = argv[++i];
    else if (a === '--turns' && argv[i + 1]) args.turns = Number(argv[++i]);
    else if (a === '--cold-turn' && argv[i + 1]) args.coldTurn = Number(argv[++i]);
    else if (a === '--cold-count' && argv[i + 1]) args.coldCount = Number(argv[++i]);
    else if (a === '--idle-turn' && argv[i + 1]) args.idleTurn = Number(argv[++i]);
    else if (a === '--refine-interval' && argv[i + 1]) args.refineInterval = Number(argv[++i]);
  }
  return args;
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  if (!args.dryRun) {
    loadDotEnv(REPO_ROOT);
    args.llmConfig = resolveRoleConfig('chat');
  }
  const report = await runSelfPlay(args);
  const d = report.diagnostics;
  const c = d.coherenceAndAmnesia;
  console.log(`[eval:selfplay] Completed ${report.transcript.length} turns (${report.mode}, seed=${report.seed}, scenario=${report.scenarioId}, label=${report.label})`);
  console.log(`  gate: ${report.gate.passed ? 'PASS' : `FAIL (${report.gate.failures.length} violation(s))`}`);
  if (!report.gate.passed) {
    for (const f of report.gate.failures) {
      console.error(`  [FAIL:${f.code}] ${f.message} turns=[${f.turns.join(',')}]`);
      for (const ex of f.excerpts) console.error(`    -> ${ex}`);
    }
    process.exitCode = 2;
  }
  console.log(`  coherence: repeats=${c.exactRepeatCount}, echoes=${c.crossTurnEchoes.length}, mirrorLoops=${c.mirroringLoops.length}, stagnation=${c.stagnationWindows.length}, deadEnd=${c.deadEndLoopCount}, maxSys=${c.maxSystemPromptChars}/${SYSTEM_PROMPT_MAX_CHARS}`);
  console.log(`  pacing: coldTurns=[${d.topicPacing.coldPerturbationTurns.join(',')}], avgChars normal=${d.topicPacing.avgCharsNormal} afterCold=${d.topicPacing.avgCharsAfterCold}`);
  console.log(`  idle: turn=${d.idleGapInitiation.idleTurn}, api=${d.idleGapInitiation.idleApiSupported}, nonAbrupt=${d.idleGapInitiation.nonAbrupt}, ref=${d.idleGapInitiation.referencesSelfOrMemory} (${d.idleGapInitiation.matchedMemoryTokens.join(',') || 'none'})`);
  console.log(`  memory A: ${d.dualSubjectMemoryEvolution.A.finalChars}/${NOTEBOOK_MAX_CHARS} (self=${d.dualSubjectMemoryEvolution.A.selfRatio}, other=${d.dualSubjectMemoryEvolution.A.otherRatio}, rewrites=${d.dualSubjectMemoryEvolution.A.rewriteCount})`);
  console.log(`  memory B: ${d.dualSubjectMemoryEvolution.B.finalChars}/${NOTEBOOK_MAX_CHARS} (self=${d.dualSubjectMemoryEvolution.B.selfRatio}, other=${d.dualSubjectMemoryEvolution.B.otherRatio}, rewrites=${d.dualSubjectMemoryEvolution.B.rewriteCount})`);

  if (!args.noWrite) {
    const stamp = new Date().toISOString().replace(/[:.]/g, '-');
    const outDir = path.join(RUNS_DIR, `selfplay-${report.label}-${stamp}`);
    fs.mkdirSync(outDir, { recursive: true });
    fs.writeFileSync(path.join(outDir, 'report.json'), JSON.stringify(report, null, 2));
    fs.writeFileSync(path.join(outDir, 'transcript.md'), formatTranscriptMarkdown(report));
    console.log(`  Saved report to ${path.relative(REPO_ROOT, outDir)}`);
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    console.error('[eval:selfplay] ERROR:', err instanceof Error ? err.message : err);
    process.exit(1);
  });
}

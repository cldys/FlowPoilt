import { affirmativeClauses, unquoted } from './instruction-evidence'

type Turn =
  | { mode: 'local'; answer: string; denied?: boolean }
  | { mode: 'edit' | 'read' | 'consult'; followUp: boolean }

const capabilities = '我可以帮你解释活动流程、查证业务规则，或生成待确认的修改提案。'
const canvas = /流程|画布|节点|连线|分支|当前配置|用例|预演|提案|第[一二三四五六七八九十\d]+步/
const configuration =
  /券|积分|短信|等待|等候|延时|提醒|条件|门槛|阈值|金额|面额|限领|沉睡|未登录|会员|权益|触发|文案|字段|时长|查单|提示词|分类|配置|结束原因|模板/
const change =
  /修改|调整|更改|变更|改动|改[为成到用按]|[调设换变加减][为成到至]|设置|切换|缩短|延长|增加|提高|降低|减少|改.{1,12}为/
const inquiry =
  /[?]|怎么|如何|为什么|为何|什么|多少|哪里|哪些|有何|能否|能不能|谁|是否|会怎样|会不会|[吗呢][。!]*$/
const discussion =
  /想知道|问问|咨询|讨论|建议|优缺点|利弊|举例|讲讲|解释|讲解|分析|核对|评估|只读|翻译|用例|已经|刚才|之前|原来|假如|假设|要是/
const knowledge = /知识库|业务规则|查阅|政策|权益标准|(?<!自)定义|根据文档|查.{0,5}文档/

// Require a positive editing instruction, even if the model knows a valid
// target and value from a previous turn. A separate "积分不要改" is not consent.
function requestsProposal(instruction: string, empty: boolean) {
  const clauses = affirmativeClauses(instruction)
  if (
    clauses.some(
      (c) =>
        (change.test(c) && (configuration.test(c) || canvas.test(c))) ||
        /^(?:每笔订单|每单|每天|每日|活动期间)(?:每人)?限领一次$/.test(c),
    )
  )
    return true
  if (!empty) return false
  // A full trigger and action can define a new graph without a command verb.
  const brief = clauses.join(',')
  return (
    /(?:生成|创建|新建|编排|搭建|设计).{0,16}(?:流程|活动)/.test(brief) ||
    (/注册|手动触发|支付|实付|付款|每单/.test(brief) &&
      /券|积分|短信|通知|结束|等待/.test(brief))
  )
}

// Only the user's current instruction grants tools. Quoted content, history,
// the canvas and the model's own choice are not additional permissions.
export function turnIntent(instruction: string, empty: boolean): Turn {
  const text = unquoted(instruction).replace(/\s/g, '')
  // An unqualified cancellation applies to the turn. A field-specific
  // exclusion such as “积分不要改” is enforced by affirmativeClauses.
  const withdrawn =
    /(?:^|[。!,;])(?:但|但是|不过|请|先|暂时|现在|还是)*(?:不|别|不要|不用|不必|无需|请勿|禁止)(?:再|直接)?(?:改动?|修改|变更|调整|创建|执行|操作|动)(?:了|吧)?(?:$|[。!,;])/.test(
      text,
    )
  // A check embedded after the trigger can be a step in a new flow.
  // A request that starts by asking for a lookup remains a question.
  const query = /^(?:请|麻烦|我想|帮我|帮忙|给我)*(?:查询|查一下|查查|查证|检索|确认一下)/.test(
    text,
  )
  const questionText =
    empty && !query
      ? text.replace(
          /((?:注册|支付|手动触发|创建|编排|新建|生成).{0,40}?(?:查询|检查|判断|校验|检测)[^。!?,;]{0,10})是否/g,
          '$1',
        )
      : text
  const asking =
    query ||
    withdrawn ||
    (!empty && text.includes('如果')) ||
    inquiry.test(questionText) ||
    discussion.test(text) ||
    /(?:不|别|不要|无需|不必|不用|禁止|请勿)(?:直接|再)?(?:改动?|修改|变更|调整|创建)(?:当前|任何)?(?:流程|画布|配置|节点)/.test(
      text,
    )
  const domain =
    canvas.test(text) || configuration.test(text) || /活动|营销|规则|文档/.test(text)
  if (
    !asking &&
    (/审批|发布|上线|部署|git\b/i.test(text) ||
      /(?:^|帮我|给我|请|现在|替我|代我)(?:立即|马上|直接)发券/.test(text))
  )
    return {
      mode: 'local',
      denied: true,
      answer: '助手只提供编排建议。发布需经人工审批，不能代替你审批、发布或实际发券。',
    }

  if (/^(?:你好|您好|在吗|嗨|hello|hi|你能做什么|你是谁)[?。!,]*$/i.test(text))
    return { mode: 'local', answer: '你好！' + capabilities }
  if (!domain && /天气|气温|下雨|下雪|空气质量|股价|路况|比分|吃什么/.test(text))
    return {
      mode: 'local',
      answer:
        (/天气|气温|下雨|下雪/.test(text)
          ? '我无法查询实时天气。'
          : '这超出了编排助手的服务范围。') + capabilities,
    }

  const lookup = knowledge.test(text)
  if (!asking && !lookup && requestsProposal(instruction, empty))
    return { mode: 'edit', followUp: false }

  // The model decides whether an ordinary question needs evidence. For
  // questions about the current canvas the graph itself is the evidence.
  const read =
    !lookup &&
    (canvas.test(text) || (configuration.test(text) && /改|调|解释|配置|检查/.test(text)))
  const followUp =
    /^(?:那|再|接着|继续|刚才|上面|上次|上一|这点|它|其中|进一步|具体说|还有)|呢[?。!]*$/.test(
      text,
    )
  return { mode: read ? 'read' : 'consult', followUp }
}

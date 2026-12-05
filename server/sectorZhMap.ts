/**
 * Comprehensive Chinese Sector & Industry Taxonomy Mapping
 * Maps TradingView / Yahoo Finance English sector & industry names into detailed,
 * institutional-grade Simplified Chinese labels with concise business context.
 */

export interface SectorTranslation {
  sectorZh: string;
  industryZh: string;
  displayZh: string;
  detailZh: string;
}

const SECTOR_ZH_MAP: Record<string, { name: string; desc: string }> = {
  'electronic technology': { name: '电子科技', desc: '半导体、通信设备、消费电子及硬件制造' },
  'technology services': { name: '科技与软件服务', desc: '信息技术外包、企业软件、云计算及数字服务' },
  'technology': { name: '信息技术', desc: '软件开发、IT咨询、半导体及数字基础设施' },
  'finance': { name: '金融服务', desc: '银行、保险、资产管理、资本市场及专项信贷融资' },
  'financial services': { name: '金融服务', desc: '商业银行、投资银行、非银信贷及财富管理' },
  'energy minerals': { name: '能源矿产', desc: '石油天然气勘探、炼化营销及煤炭能源开采' },
  'energy': { name: '能源行业', desc: '传统油气开采炼化、能源贸易及综合能源供应' },
  'industrial services': { name: '工业服务', desc: '大型工程总承包、工业装置建设及环境基础设施服务' },
  'producer manufacturing': { name: '高端装备制造', desc: '工业机械、电气设备、汽车零部件及重工制造' },
  'industrials': { name: '工业制造与基建', desc: '重型装备、工程建筑、交通运输及工业供应链' },
  'consumer non-durables': { name: '日常必需消费品', desc: '食品饮料、日化家清、烟草及快消品（FMCG）' },
  'consumer defensive': { name: '必需消费品', desc: '日常快消、食品加工及抗周期家庭消费品' },
  'consumer durables': { name: '可选耐用消费品', desc: '整车制造、家用电器、家居建材及休闲消费硬件' },
  'consumer cyclical': { name: '可选周期消费', desc: '汽车、零售连锁、酒店旅游及品牌服饰' },
  'consumer services': { name: '消费者服务', desc: '酒店文旅、餐饮连锁、传媒娱乐及教育服务' },
  'retail trade': { name: '零售贸易', desc: '综合百货、品牌连锁零售、电商及专卖渠道' },
  'health technology': { name: '医疗健康与制药', desc: '创新药、仿制药、生物医药及医疗器械研发生产' },
  'health services': { name: '医疗健康服务', desc: '连锁医院、医学诊断检验及医疗护理机构' },
  'healthcare': { name: '医药生物与健康', desc: '制药研发、原料药制造、医疗器械及医疗服务' },
  'process industries': { name: '基础化工与材料', desc: '特种化工、农业化肥、造纸包装及工业原料加工' },
  'non-energy minerals': { name: '金属与非能源矿产', desc: '钢铁冶炼、有色金属、贵金属及水泥建材开采' },
  'basic materials': { name: '基础原材料', desc: '化工材料、钢铁有色、建筑材料及特种化学品' },
  'utilities': { name: '公用事业', desc: '发电输电、新能源电力、燃气供应及城市水务' },
  'communications': { name: '通信运营与传媒', desc: '电信运营商、宽带网络、数字媒体及通信基建' },
  'communication services': { name: '通信与传媒服务', desc: '移动通信、互联网平台及综合文化传媒' },
  'transportation': { name: '交通运输与物流', desc: '航运港口、铁路公路、航空运输及综合物流' },
  'commercial services': { name: '商业专业服务', desc: '企业外包、商业咨询、人力资源及综合商业支持' },
  'distribution services': { name: '分销与供应链贸易', desc: '大宗商品贸易、医疗及工业品批发分销' },
  'real estate': { name: '房地产与园区开发', desc: '住宅商业地产开发、REITs及产业园区运营' },
  'miscellaneous': { name: '综合多元业务', desc: '跨行业控股集团与多元化产业投资' }
};

const INDUSTRY_ZH_MAP: Record<string, { name: string; desc: string }> = {
  // Tech & IT
  'information technology services': { name: '信息技术与软件外包服务', desc: '全球企业级IT咨询、系统集成、云迁移与数字化转型服务' },
  'packaged software': { name: '行业应用软件', desc: '企业级SaaS、ERP与标准化商业软件研发销售' },
  'internet software/services': { name: '互联网软件与平台服务', desc: '在线平台运营、数字生态及云端应用服务' },
  'semiconductors': { name: '半导体与集成电路', desc: '芯片设计、晶圆制造及先进封装测试' },
  'electronic equipment/instruments': { name: '电子仪器与精密设备', desc: '工业检测仪器、自动化控制与电子模组制造' },
  'telecommunications equipment': { name: '通信网络设备', desc: '基站、光通信及企业级网络硬件设备' },
  'computer processing hardware': { name: '计算机与算力硬件', desc: '服务器、数据中心硬件与终端计算设备' },

  // Finance
  'major banks': { name: '大型综合商业银行', desc: '全国性零售与对公存贷款、资产托管及综合金融业务' },
  'regional banks': { name: '区域性商业银行', desc: '深耕区域市场的中小微企业信贷及零售银行业务' },
  'finance/rental/leasing': { name: '金融租赁与专项信贷融资', desc: '基础设施项目融资、设备金融租赁及中长期专项信贷支持' },
  'financial conglomerates': { name: '综合金融控股集团', desc: '横跨银行、保险、证券及资产管理的综合金融平台' },
  'investment banks/brokers': { name: '投资银行与证券经纪', desc: '资本市场承销、证券交易经纪及机构投研服务' },
  'investment managers': { name: '资产与基金管理', desc: '公募/私募基金、财富管理及养老金资产配置' },
  'multi-line insurance': { name: '综合保险服务', desc: '寿险、财险、健康险及再保险综合承保业务' },
  'life/health insurance': { name: '人寿与健康保险', desc: '长期寿险保障、年金及商业健康险产品' },
  'property/casualty insurance': { name: '财产与意外保险', desc: '车险、企财险、工程险及责任险承保' },
  'real estate development': { name: '房地产开发运营', desc: '住宅社区、商业综合体及城市更新开发' },
  'real estate investment trusts': { name: '不动产投资信托(REITs)', desc: '持有商用物业并分配稳定租金分红的信托基金' },

  // Energy & Materials & Chemicals
  'oil refining/marketing': { name: '石油炼化与综合能源营销', desc: '原油炼制加工、石化产品生产及全国成品油零售网络' },
  'integrated oil': { name: '一体化石油天然气', desc: '涵盖上游油气勘探开采、中游管输及下游炼化全产业链' },
  'oil & gas production': { name: '油气勘探与生产', desc: '陆上及海上油气田勘探开发与原油天然气开采' },
  'oil & gas pipelines': { name: '油气管网储运', desc: '天然气长输管道、城市燃气干线及能源仓储物流' },
  'coal': { name: '煤炭开采与能源供应', desc: '动力煤及冶金煤开采、洗选与电厂长协供应' },
  'chemicals: specialty': { name: '精细与特种化学品', desc: '高附加值精细化工品、工业催化剂及定制化学中间体' },
  'chemicals: major diversified': { name: '综合基础化工', desc: '氯碱、纯碱、基础无机及有机化工原料规模化制造' },
  'chemicals: agricultural': { name: '农化与化肥植保', desc: '农药原药制剂、化肥及现代农业植保产品' },
  'industrial specialties': { name: '工业特种材料', desc: '工业气体、特种涂层、粘合剂及高性能复合材料' },
  'steel': { name: '钢铁冶炼与压延', desc: '粗钢冶炼、板材长材及高端特种钢材制造' },
  'aluminum': { name: '铝业冶炼与加工', desc: '氧化铝、电解铝冶炼及轻量化铝材加工' },
  'precious metals': { name: '贵金属采选冶炼', desc: '黄金、白银及铂族金属矿山开采与精炼' },
  'other metals/minerals': { name: '有色金属与矿产采选', desc: '锌、铜、铁矿石及稀有工业矿产资源开发' },
  'construction materials': { name: '水泥与建筑材料', desc: '水泥熟料、混凝土及基础设施建设核心建材' },

  // Industrials & Engineering & Defense
  'engineering & construction': { name: '工程建设与总承包(EPC)', desc: '大型工业装置、环保能源工程、铁路基建及交钥匙总承包服务' },
  'industrial machinery': { name: '工业机械与成套装备', desc: '重型制造装备、工业泵阀、自动化产线及核心机械部件' },
  'electrical products': { name: '输变电与电气设备', desc: '变压器、开关柜、电网自动化及工业电力装备' },
  'aerospace & defense': { name: '航空航天与国防军工', desc: '国防电子、雷达通信、军用舰船飞机及航天配套制造' },
  'building products': { name: '建筑配套与暖通设备', desc: '商用空调制冷、管道管件及楼宇机电系统' },
  'metal fabrication': { name: '精密金属加工与铸锻', desc: '大型锻件、精密金属结构件及工业管道制造' },
  'trucks/construction/farm machinery': { name: '工程机械与商用车辆', desc: '重卡、农机、矿山及基建工程机械制造' },
  'auto parts: oem': { name: '汽车核心零部件', desc: '动力总成、底盘制动、汽车电子及整车厂一级配套' },
  'motor vehicles': { name: '整车研发与制造', desc: '乘用车、两轮车、新能源车及商用车整车制造销售' },

  // Consumer & Retail
  'food: major diversified': { name: '综合食品制造', desc: '大众包装食品、调味品及健康营养消费食品' },
  'household/personal care': { name: '家居个护与日化', desc: '个人护理、洗护日化、食用油及家庭高频消费品' },
  'beverages: non-alcoholic': { name: '软饮料与饮品制造', desc: '瓶装饮用水、碳酸及果汁功能饮料灌装分销' },
  'beverages: alcoholic': { name: '酒类酿造与品牌营销', desc: '烈酒、啤酒及葡萄酒生产与全国渠道分销' },
  'tobacco': { name: '烟草与多元化快消', desc: '卷烟主业叠加食品快消、酒店及纸业包装综合经营' },
  'apparel/footwear': { name: '品牌服饰与鞋履', desc: '时尚服装设计、品牌连锁门店及全渠道零售' },
  'apparel/footwear retail': { name: '时尚服饰连锁零售', desc: '大型时尚百货与快时尚多品牌门店零售运营' },
  'department stores': { name: '百货商超与综合零售', desc: '线下大型商超、购物中心及多品类零售网络' },
  'specialty stores': { name: '垂直专业连锁零售', desc: '珠宝钟表、家电数码或细分领域品牌专卖连锁' },
  'hotels/resorts/cruise lines': { name: '酒店度假村与文旅', desc: '高端连锁酒店、度假物业运营与商旅接待' },
  'restaurants': { name: '连锁餐饮服务', desc: '全国快餐、休闲餐饮品牌特许经营与外卖零售' },

  // Healthcare & Pharma
  'pharmaceuticals: generic': { name: '仿制药与制剂制造', desc: '高质量仿制药、原料药(API)生产及欧美/新兴市场出口' },
  'pharmaceuticals: major': { name: '大型综合制药', desc: '处方药、专科药研发生产与全球医药商业化' },
  'pharmaceuticals: other': { name: '特色制药与原料药', desc: '专科制剂、合同研发生产(CDMO)及特色原料药' },
  'biotechnology': { name: '生物医药与创新研发', desc: '单抗、疫苗及前沿生物制剂研发生产' },
  'hospital/nursing management': { name: '连锁医院与临床医疗', desc: '综合专科医院网络、诊疗中心及医学健康管理' },
  'medical specialties': { name: '医疗器械与耗材', desc: '诊断设备、手术耗材及临床医疗器具制造' },

  // Utilities, Telecom & Transport
  'electric utilities': { name: '电力生产与电网运营', desc: '火电、水电、风光新能源发电及跨区输配电网' },
  'alternative power generation': { name: '新能源与清洁电力', desc: '风电、光伏及生物质能清洁发电站开发运营' },
  'gas distributors': { name: '城市燃气分销', desc: '管道天然气(PNG)与车用压缩天然气(CNG)零售配送' },
  'wireless telecommunications': { name: '移动无线通信运营', desc: '4G/5G移动通信网络、宽带接入及数字增值业务' },
  'major telecommunications': { name: '综合电信运营商', desc: '固网宽带、移动通信及企业专线基础设施服务' },
  'marine shipping': { name: '远洋航运与海运物流', desc: '干散货、油轮、集装箱船队及海工船务运输' },
  'other transportation': { name: '港口机场与综合物流', desc: '集装箱港口码头、铁路货运及供应链基础设施' },
  'airlines': { name: '航空客货运', desc: '国内国际商业客运航线与航空货运服务' },
  'air freight/couriers': { name: '快递与综合物流服务', desc: '全国快递网络、电商履约仓储与零担快运' },
  'telecommunications': { name: '电信与网络基础设施', desc: '通信铁塔、光纤网络及电信综合运营' }
};

const COUNTRY_ZH_MAP: Record<string, string> = {
  india: '印度',
  'united states': '美国',
  usa: '美国',
  'south korea': '韩国',
  korea: '韩国',
  china: '中国',
  'hong kong': '中国香港',
  japan: '日本',
  'united kingdom': '英国',
  germany: '德国',
  singapore: '新加坡',
  taiwan: '中国台湾',
  australia: '澳大利亚',
  canada: '加拿大'
};

export function translateCountryZh(country?: string, market?: string): string {
  const key = String(country || '').trim().toLowerCase();
  if (key && COUNTRY_ZH_MAP[key]) return COUNTRY_ZH_MAP[key];
  if (market === 'in') return '印度';
  if (market === 'kr') return '韩国';
  if (market === 'us') return '美国';
  if (market === 'hk') return '中国香港';
  if (market === 'cn') return '中国';
  if (market === 'crypto') return '全球加密市场';
  return country || '全球市场';
}

export function translateSectorIndustryZh(
  rawSector?: string,
  rawIndustry?: string,
  market?: string,
  assetType?: string
): SectorTranslation {
  if (market === 'crypto' || String(assetType || '').includes('加密')) {
    return {
      sectorZh: '数字资产与区块链',
      industryZh: '加密货币现货与链上生态',
      displayZh: '数字资产 · 加密货币与区块链网络',
      detailZh: '7×24小时全球连续交易的数字资产，受链上流动性、宏观利率及市场风险偏好驱动'
    };
  }
  if (String(assetType || '').includes('指数')) {
    return {
      sectorZh: '市场基准指数',
      industryZh: '综合宽基市场指数',
      displayZh: '市场指数 · 宽基综合基准指数',
      detailZh: '追踪区域核心大盘成份股整体表现的市值加权基准指数'
    };
  }

  const secRaw = String(rawSector || '').trim();
  const indRaw = String(rawIndustry || '').trim();
  const secKey = secRaw.toLowerCase();
  const indKey = indRaw.toLowerCase();

  let secHit = SECTOR_ZH_MAP[secKey];
  if (!secHit && secKey) {
    for (const [k, v] of Object.entries(SECTOR_ZH_MAP)) {
      if (secKey.includes(k) || k.includes(secKey)) {
        secHit = v;
        break;
      }
    }
  }

  let indHit = INDUSTRY_ZH_MAP[indKey];
  if (!indHit && indKey) {
    for (const [k, v] of Object.entries(INDUSTRY_ZH_MAP)) {
      if (indKey.includes(k) || k.includes(indKey)) {
        indHit = v;
        break;
      }
    }
  }

  const sectorZh = secHit?.name || (secRaw ? secRaw : '综合行业');
  const industryZh = indHit?.name || (indRaw ? indRaw : '');

  let displayZh = sectorZh;
  if (industryZh && industryZh !== sectorZh) {
    displayZh = `${sectorZh} · ${industryZh}`;
  } else if (!secHit && !indHit && !secRaw && !indRaw) {
    displayZh = '综合行业 · 上市企业';
  }

  const detailZh =
    indHit?.desc ||
    secHit?.desc ||
    (displayZh !== '综合行业 · 上市企业'
      ? `主营业务归属${displayZh}赛道`
      : '跨领域综合业务上市企业');

  return {
    sectorZh,
    industryZh,
    displayZh,
    detailZh
  };
}

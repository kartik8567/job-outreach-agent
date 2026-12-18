// Default ICP (ideal company profile) keyword lists. Kartik can edit every list in Settings; an edited list
// replaces the default one. Matching is case-insensitive on whole words / phrases.
export const ICP_RULE_KEYS = ['software', 'stack', 'places', 'investors', 'staffing', 'services', 'training', 'nonSoftware', 'hardware', 'bigCompanies'];

export const ICP_RULE_LABELS = {
  software: 'Signals that a company builds software',
  stack: 'Stack that fits Kartik',
  places: 'Preferred places (Delhi NCR, Bengaluru)',
  investors: 'Known investors / accelerators',
  staffing: 'Skip: staffing and recruitment agencies',
  services: 'Skip: outsourcing and IT services firms',
  training: 'Skip: training institutes and coaching',
  nonSoftware: 'Skip: non-software businesses',
  hardware: 'Skip: hardware / materials / deep-tech labs (unless they clearly sell software)',
  bigCompanies: 'Skip: big established companies (on top of the built-in list)',
};

export const DEFAULT_ICP_RULES = {
  software: ['software', 'saas', 'b2b saas', 'platform', 'app', 'apps', 'mobile app', 'web app', 'api', 'apis', 'sdk', 'dashboard',
    'cloud', 'developers', 'developer tools', 'devtools', 'open source', 'open-source', 'automation', 'workflow', 'workflows', 'analytics',
    'data platform', 'llm', 'llms', 'genai', 'generative ai', 'machine learning', 'ai agents', 'agentic', 'copilot', 'chatbot', 'crm', 'erp',
    'fintech', 'insurtech', 'healthtech', 'edtech', 'legaltech', 'proptech', 'regtech', 'marketplace', 'integrations', 'no-code', 'low-code',
    'infrastructure software', 'data security', 'cybersecurity', 'observability', 'database', 'payments platform', 'lending platform',
    'web platform', 'online platform', 'enterprise ai', 'ai platform', 'ai-powered', 'ai-native', 'subscription software'],
  stack: ['node.js', 'nodejs', 'node', 'python', 'react', 'react.js', 'next.js', 'nextjs', 'typescript', 'javascript', 'express', 'fastapi',
    'django', 'flask', 'postgresql', 'postgres', 'mongodb', 'redis', 'aws', 'gcp', 'google cloud', 'azure', 'docker', 'kubernetes',
    'llm', 'llms', 'genai', 'openai', 'langchain', 'rag', 'machine learning'],
  places: ['delhi', 'new delhi', 'delhi ncr', 'ncr', 'gurugram', 'gurgaon', 'noida', 'greater noida', 'faridabad', 'ghaziabad',
    'bengaluru', 'bangalore'],
  investors: ['y combinator', 'yc', 'sequoia', 'peak xv', 'accel', 'blume', 'lightspeed', 'elevation capital', 'nexus venture',
    'kalaari', 'matrix partners', 'z47', 'antler', 'techstars', '100x.vc', 'venture catalysts', 'better capital', 'stellaris',
    'chiratae', 'prime venture', 'info edge', 'surge', 'india quotient', 'titan capital', 'general catalyst', 'a16z', 'tiger global',
    'speciale invest', 'inflection point', 'we founder circle', 'rainmatter', 'a91', 'bessemer', 'rtp global', 'vertex ventures',
    'prosus', 'unicorn india ventures', 'transition vc', 'jackson square', 'shastra vc', 'navam capital', 'iima ventures', 'incubated',
    'incubator', 'accelerator', 'indiaai mission', 'earlybird', 'kae capital', 'fireside', 'ideaspring', 'pentara', 'sharrp'],
  staffing: ['staffing', 'staffing agency', 'staffing solutions', 'recruitment agency', 'recruitment firm', 'recruitment services',
    'recruitment solutions', 'recruiting agency', 'manpower', 'manpower consultancy', 'placement agency', 'placement consultants',
    'placement consultancy', 'headhunting', 'headhunters', 'executive search', 'talent acquisition services', 'rpo', 'contract staffing',
    'on behalf of our client', 'for one of our clients', 'for our client', 'payroll outsourcing'],
  services: ['it services', 'it consulting', 'it solutions company', 'software development company', 'software development services',
    'custom software development', 'outsourcing', 'outsourced', 'offshore development', 'staff augmentation', 'dedicated developers',
    'hire developers', 'hire dedicated', 'web development company', 'web development services', 'app development company',
    'app development services', 'mobile app development company', 'digital agency', 'development agency', 'digital marketing agency',
    'consulting services', 'we build apps for', 'software consultancy', 'bpo', 'kpo'],
  training: ['training institute', 'coaching institute', 'coaching classes', 'coaching centre', 'coaching center', 'placement guarantee',
    'guaranteed placement', 'job guarantee', '100% placement', 'placement assistance', 'certification course', 'certification courses',
    'courses with placement', 'bootcamp', 'learn to code', 'upskilling programs', 'training and placement', 'niit', 'aptech', 'jetking'],
  nonSoftware: ['fashion', 'apparel', 'clothing', 'garments', 'footwear', 'jewellery', 'jewelry', 'kitchen appliances', 'appliances',
    'toys', 'dessert', 'desserts', 'dairy', 'milk', 'snacks', 'pet food', 'pet nutrition', 'nutrition brand', 'consumer health brand',
    'skincare', 'cosmetics', 'beauty brand', 'd2c brand', 'consumer brand', 'furniture', 'mattress', 'real estate', 'construction',
    'cement', 'packaging', 'textiles', 'fertilizer', 'fertiliser', 'pharma', 'pharmaceutical', 'hospital', 'hospitals', 'clinic chain',
    'rehabilitation', 'restaurant', 'restaurants', 'cafe', 'cloud kitchen', 'hotel', 'hotels', 'store network', 'retail stores',
    'franchise', 'school', 'schools', 'ngo', 'non-profit', 'nonprofit'],
  hardware: ['hardware', 'semiconductor', 'semiconductors', 'chip', 'chips', 'chip ip', 'risc-v', 'silicon', 'battery', 'batteries',
    'flow battery', 'energy storage', 'thermal energy storage', 'ev charging', 'charging network', 'charging stations', 'drone',
    'drones', 'cargo drone', 'uav', 'jet engine', 'jet engines', 'engines', 'aerospace', 'satellite', 'satellites', 'rocket', 'rockets',
    'launch vehicle', 'nuclear', 'reactor', 'thorium', 'materials', 'advanced materials', 'materials science', 'materials lab',
    'sensor', 'sensors', 'manufacturing', 'factory', 'solar', 'hydrogen', 'electrolyser', 'defence', 'defense', 'battlefield',
    'biotech lab', 'wet lab', 'robots', 'humanoid'],
  bigCompanies: ['gitlab', 'rubrik', 'atlassian', 'salesforce', 'oracle', 'ibm', 'adobe', 'intel', 'cisco', 'sap', 'uber', 'airbnb',
    'netflix', 'shopify', 'zoho', 'freshworks', 'razorpay', 'cred', 'zerodha', 'meesho', 'nykaa', 'lenskart', 'policybazaar',
    'ola electric', 'country delight', 'accenture', 'cognizant', 'capgemini', 'deloitte', 'tech mahindra', 'ltimindtree', 'hexaware'],
};

// Cleans a list typed in Settings: trimmed, lower-case, unique, short.
export function cleanRuleList(v) {
  const arr = Array.isArray(v) ? v : String(v ?? '').split(/\n|,/);
  return [...new Set(arr.map((x) => String(x).trim().toLowerCase()).filter(Boolean))].map((x) => x.slice(0, 60)).slice(0, 300);
}

// Settings value -> a full rule set (missing lists fall back to the defaults).
export function rulesFrom(saved) {
  const out = {};
  for (const k of ICP_RULE_KEYS) out[k] = Array.isArray(saved?.[k]) ? saved[k] : DEFAULT_ICP_RULES[k];
  return out;
}

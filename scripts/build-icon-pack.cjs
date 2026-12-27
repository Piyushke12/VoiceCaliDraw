// Builds public/library/icons.json from the Lucide icon set (npm i -D lucide-static; ISC licence).
// usage: node scripts/build-icon-pack.cjs
const fs = require("fs"), path = require("path");
const dir = path.join("node_modules", "lucide-static", "icons");
const COLORS = { blue: "#1971c2", green: "#2f9e44", orange: "#e8590c", violet: "#6741d9", red: "#c92a2a", teal: "#0c8599", gray: "#495057" };
// [lucide icon, key, label, color, keywords]
const ICONS = [
  ["user", "user", "User", "violet", "person customer actor end user"],
  ["users", "users", "Users", "violet", "people team group customers clients users"],
  ["laptop", "client", "Client", "violet", "client laptop desktop computer browser machine"],
  ["smartphone", "mobile", "Mobile app", "violet", "mobile phone ios android app device"],
  ["monitor", "webapp", "Web app", "violet", "web application website frontend ui page dashboard"],
  ["server", "server", "Server", "blue", "server host vm node machine"],
  ["server-cog", "service", "Service", "blue", "service microservice api backend application app"],
  ["boxes", "cluster", "Cluster", "blue", "cluster instances replicas scaled autoscaling pods"],
  ["cpu", "worker", "Worker", "blue", "worker consumer processor job runner compute cpu"],
  ["container", "container", "Container", "blue", "container docker image pod kubernetes k8s"],
  ["split", "loadbalancer", "Load balancer", "blue", "balancer lb load ingress traffic"],
  ["router", "gateway", "Gateway", "teal", "gateway router proxy nginx"],
  ["globe", "cdn", "CDN", "teal", "cdn edge dns domain internet web"],
  ["network", "network", "Network", "teal", "network vpn vpc subnet"],
  ["cloud", "cloud", "Cloud", "teal", "cloud saas external aws gcp azure"],
  ["shield-check", "auth", "Auth", "red", "auth authentication authorization iam login sso identity oauth security firewall"],
  ["key-round", "token", "Token", "red", "token key credential credentials secret apikey certificate password fcm apn"],
  ["gauge", "ratelimiter", "Rate limiter", "red", "limiter throttle quota ratelimit"],
  ["database", "database", "Database", "green", "database db datastore sql postgres postgresql mysql relational rdbms"],
  ["database-zap", "cache", "Cache", "green", "cache caching redis memcached in-memory"],
  ["hard-drive", "storage", "Storage", "green", "storage disk volume block filesystem s3 bucket blob object files"],
  ["archive", "archive", "Archive", "green", "archive backup cold glacier"],
  ["credit-card", "payment", "Payment", "green", "payment payments billing stripe checkout"],
  ["list-end", "queue", "Message queue", "orange", "queue queues mq sqs broker rabbitmq kafka topic buffer jobs"],
  ["workflow", "pipeline", "Pipeline", "orange", "pipeline stream etl workflow orchestration"],
  ["mail", "email", "Email", "orange", "email mail smtp inbox ses sendgrid"],
  ["bell", "notification", "Notification", "orange", "notification notifications alert alerts push"],
  ["message-square", "sms", "SMS", "orange", "sms text twilio chat"],
  ["zap", "trigger", "Trigger", "orange", "trigger event lambda serverless function"],
  ["webhook", "webhook", "Webhook", "orange", "webhook callback hook"],
  ["timer", "scheduler", "Scheduler", "gray", "scheduler cron timer schedule delay"],
  ["refresh-cw", "retry", "Retry", "orange", "retry retries replay"],
  ["bot", "ai", "AI model", "violet", "ai llm model ml agent gpt"],
  ["search", "search", "Search", "teal", "search elasticsearch index solr opensearch"],
  ["activity", "monitoring", "Monitoring", "gray", "monitoring metrics observability logging grafana prometheus telemetry analytics"],
  ["shopping-cart", "cart", "Cart", "blue", "cart shop order orders ecommerce store"],
  ["file-text", "document", "Document", "gray", "document file log logs report"],
  ["code", "code", "Code", "gray", "code script source"],
  ["git-branch", "git", "Git", "gray", "git github gitlab repo repository"],
  ["terminal", "cli", "CLI", "gray", "cli terminal shell console"],
  ["plug", "integration", "Integration", "gray", "integration plugin connector adapter"],
];
const out = {};
for (const [name, key, label, color, kw] of ICONS) {
  let svg = fs.readFileSync(path.join(dir, name + ".svg"), "utf8");
  svg = svg.replace(/<!--[\s\S]*?-->/g, "").replace(/\sclass="[^"]*"/, "").replace(/currentColor/g, COLORS[color])
    .replace(/stroke-width="2"/, 'stroke-width="1.75"').replace(/width="24"\s+height="24"/, 'width="96" height="96"').replace(/\s+/g, " ").replace(/> </g, "><").trim();
  out[key] = { label, color, keywords: kw.split(" "), svg };
}
fs.mkdirSync("public/library", { recursive: true });
fs.writeFileSync("public/library/icons.json", JSON.stringify(out));
console.log(Object.keys(out).length, "icons,", (fs.statSync("public/library/icons.json").size / 1024).toFixed(0), "KB");

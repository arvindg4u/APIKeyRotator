package config

import (
	"fmt"
	"os"
	"strconv"
	"strings"
)

const (
	// DefaultKeyCooldownSeconds 上游返回 429 但没有给出 Retry-After 时使用的默认冷却时长 (秒)。
	// 设置为 0 可关闭冷却机制，退化为"纯轮询 + 失败即换下一个 Key"。
	DefaultKeyCooldownSeconds = 60
	// DefaultMaxKeyCooldownSeconds 单次冷却的上限 (秒)，避免上游给出超长的 Retry-After 把 Key 永久封存
	DefaultMaxKeyCooldownSeconds = 1800
	// DefaultUpstreamUserAgent 客户端没带 User-Agent 时使用的兜底 UA。
	// 不填的话 Go 会发出 "Go-http-client/1.1"，不少 WAF/CDN 会直接拦截并返回 403。
	DefaultUpstreamUserAgent = "Mozilla/5.0 (compatible; APIKeyRotator/1.0; +https://github.com/arvindg4u/APIKeyRotator)"
	// DefaultWAFRetryUserAgent 命中 WAF 拦截页 (403/401 + 非 JSON) 时重试使用的 UA。
	// 拦截是请求指纹 (通常是客户端 UA) 的问题，换 Key 没用，换成普通浏览器 UA 再试一次往往就通了。
	DefaultWAFRetryUserAgent = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/125.0.0.0 Safari/537.36"
	// DefaultFreeTierCooldownSeconds 上游返回 free_tier_limit_reached 且正文里
	// 没有可解析的恢复时间时使用的兜底冷却时长 (秒)。
	DefaultFreeTierCooldownSeconds = 43200 // 12h
	// DefaultFreeTierMaxCooldownSeconds 单次免费额度冷却的上限 (秒)。
	// 免费额度按 7 天滚动窗口恢复, 所以允许冷却到 7 天。
	DefaultFreeTierMaxCooldownSeconds = 604800 // 7 days
	// DefaultSearchExhaustedCooldownSeconds 搜索账号额度耗尽 (Tavily 432/433)
	// 之后的冷却时长 (秒)。额度按月恢复且错误里没有恢复时间戳, 用 24h 定时
	// 冷却让 Key 在额度重置后自动回到轮换。
	DefaultSearchExhaustedCooldownSeconds = 86400 // 24h
	// DefaultSearchExhaustedMaxCooldownSeconds 单次搜索额度冷却上限 (秒)。
	DefaultSearchExhaustedMaxCooldownSeconds = 604800 // 7 days
	// DefaultCreditsExhaustedCooldownSeconds 上游账号额度耗尽 (HTTP 402,
	// 例如 ElevenLabs insufficient_credits) 后的冷却时长 (秒)。账号可能需要
	// 充值/账单周期重置, 先按 24h 定时冷却, 到期后自动回到轮换。
	DefaultCreditsExhaustedCooldownSeconds = 86400 // 24h
	// DefaultCreditsExhaustedMaxCooldownSeconds 单次额度耗尽冷却上限 (秒)。
	DefaultCreditsExhaustedMaxCooldownSeconds = 604800 // 7 days
)

// Config 应用配置结构
type Config struct {
	// 数据库配置
	DBType       string // "mysql" 或 "sqlite"
	DatabaseURL  string // MySQL连接字符串
	DatabasePath string // SQLite文件路径

	// 缓存配置
	CacheType     string // "redis" 或 "memory"
	RedisURL      string
	RedisHost     string
	RedisPort     int
	RedisPassword string

	// 服务器配置
	Port string

	// JWT配置
	JWTSecret string

	// 管理员配置
	AdminUsername string
	AdminPassword string
	AdminUser     string // 别名，兼容性

	// 代理配置
	ProxyTimeout       int
	GlobalProxyKeys    string // 逗号分隔的多个密钥，也支持单个密钥
	ProxyPublicBaseURL string

	// Key 冷却配置 (上游返回 429 之后，该 Key 被降权的时长，单位秒)
	// 设置为 0 可以关闭冷却，退化为"每次请求纯轮询 + 失败即换下一个 Key"
	KeyCooldownSeconds    int
	KeyMaxCooldownSeconds int

	// 免费额度 (free_tier_limit_reached) 的专用冷却。
	// 免费额度按滚动 7 天窗口恢复, 用普通 429 冷却会导致 Key 过早被重试。
	FreeTierCooldownSeconds    int
	FreeTierMaxCooldownSeconds int

	// 搜索账号额度耗尽 (Tavily 432/433) 的定时冷却。
	// 额度按月恢复且错误里没有恢复时间戳, 冷却到期后 Key 会自动回到轮换。
	SearchExhaustedCooldownSeconds    int
	SearchExhaustedMaxCooldownSeconds int

	// 上游账号额度耗尽 (HTTP 402 / insufficient_credits) 的定时冷却。
	CreditsExhaustedCooldownSeconds    int
	CreditsExhaustedMaxCooldownSeconds int

	// 上游请求的默认 User-Agent。
	// 客户端没带 UA 时使用，避免发出 Go 默认的 "Go-http-client/1.1" 被 WAF/CDN 拦截。
	UpstreamUserAgent string

	// 命中 WAF 拦截页时重试使用的 User-Agent。
	// 显式设置为空字符串可以关闭这个重试。
	WAFRetryUserAgent string

	// 是否在命中 WAF 拦截页时用 WAFRetryUserAgent 重试一次。
	UpstreamWAFRetry bool

	// Egress (出站网络路径) 配置。
	// EGRESS_ENDPOINTS 支持 JSON 数组或 "id=url,id2=url2" 简写。
	// 每个 endpoint 是一个 HTTP CONNECT 代理 (例如 wireproxy)。
	EgressEnabled         bool
	EgressEndpoints       string
	EgressStickySeconds   int
	EgressCooldownSeconds int
	EgressCooldownOn429   bool

	// 日志配置
	LogLevel string
}

// GetGlobalProxyKeys 获取所有有效的代理密钥列表
// 支持单个密钥或逗号分隔的多个密钥
func (c *Config) GetGlobalProxyKeys() []string {
	// 分割逗号分隔的密钥，并去除空白字符
	keys := strings.Split(c.GlobalProxyKeys, ",")
	var result []string
	for _, key := range keys {
		trimmed := strings.TrimSpace(key)
		if trimmed != "" {
			result = append(result, trimmed)
		}
	}
	return result
}

// Load 加载配置
func Load() *Config {
	adminUsername := getEnv("ADMIN_USERNAME", "admin")

	// 自动检测数据库类型
	dbType := detectDatabaseType()

	// 自动检测缓存类型
	cacheType := detectCacheType()

	config := &Config{
		DBType:             dbType,
		DatabaseURL:        buildDatabaseURL(),
		DatabasePath:       getEnv("DATABASE_PATH", "/app/data/api_key_rotator.db"),
		CacheType:          cacheType,
		RedisURL:           getEnv("REDIS_URL", "redis://localhost:6379/0"),
		RedisHost:          getEnv("REDIS_HOST", "localhost"),
		RedisPort:          getEnvAsInt("REDIS_PORT", 6379),
		RedisPassword:      getEnv("REDIS_PASSWORD", ""),
		Port:               getServerPort(),
		JWTSecret:          getEnv("JWT_SECRET", "your-secret-key"),
		AdminUsername:      adminUsername,
		AdminPassword:      getEnv("ADMIN_PASSWORD", "admin123"),
		AdminUser:          adminUsername, // 别名，兼容性
		ProxyTimeout:       getEnvAsInt("PROXY_TIMEOUT", 30),
		GlobalProxyKeys:    getEnv("GLOBAL_PROXY_KEYS", "your-global-proxy-key"),
		ProxyPublicBaseURL: getEnv("PROXY_PUBLIC_BASE_URL", "http://localhost:8000"),

		// 上游限流 (429) 之后的 Key 冷却时长。上游给出 Retry-After 时以其为准。
		KeyCooldownSeconds:    getEnvAsInt("KEY_COOLDOWN_SECONDS", DefaultKeyCooldownSeconds),
		KeyMaxCooldownSeconds: getEnvAsInt("KEY_MAX_COOLDOWN_SECONDS", DefaultMaxKeyCooldownSeconds),

		FreeTierCooldownSeconds:    getEnvAsInt("FREE_TIER_COOLDOWN_SECONDS", DefaultFreeTierCooldownSeconds),
		FreeTierMaxCooldownSeconds: getEnvAsInt("FREE_TIER_MAX_COOLDOWN_SECONDS", DefaultFreeTierMaxCooldownSeconds),

		SearchExhaustedCooldownSeconds:    getEnvAsInt("SEARCH_EXHAUSTED_COOLDOWN_SECONDS", DefaultSearchExhaustedCooldownSeconds),
		SearchExhaustedMaxCooldownSeconds: getEnvAsInt("SEARCH_EXHAUSTED_MAX_COOLDOWN_SECONDS", DefaultSearchExhaustedMaxCooldownSeconds),

		CreditsExhaustedCooldownSeconds:    getEnvAsInt("CREDITS_EXHAUSTED_COOLDOWN_SECONDS", DefaultCreditsExhaustedCooldownSeconds),
		CreditsExhaustedMaxCooldownSeconds: getEnvAsInt("CREDITS_EXHAUSTED_MAX_COOLDOWN_SECONDS", DefaultCreditsExhaustedMaxCooldownSeconds),

		// 客户端没带 User-Agent 时的兜底值
		UpstreamUserAgent: getUpstreamUserAgent(),

		// 命中 WAF 拦截页时的重试 UA，以及是否启用这个重试
		WAFRetryUserAgent: getWAFRetryUserAgent(),
		UpstreamWAFRetry:  getUpstreamWAFRetry(),

		// 出站网络路径 (可选): 显式代理池, 不再依赖全局 HTTP_PROXY。
		EgressEnabled:         getEnvAsBool("EGRESS_ENABLED", false),
		EgressEndpoints:       getEnv("EGRESS_ENDPOINTS", ""),
		EgressStickySeconds:   getEnvAsInt("EGRESS_STICKY_SECONDS", 900),
		EgressCooldownSeconds: getEnvAsInt("EGRESS_COOLDOWN_SECONDS", 300),
		EgressCooldownOn429:   getEnvAsBool("EGRESS_COOLDOWN_ON_429", false),

		LogLevel: getEnv("LOG_LEVEL", "info"),
	}

	return config
}

// getServerPort resolves the listen port.
// PORT wins when set (Render/Heroku/Fly inject it; the root Dockerfile also
// bakes BACKEND_PORT=8000, which must not override the platform port).
// Otherwise BACKEND_PORT applies, defaulting to 8000 for local runs.
func getServerPort() string {
	if value := os.Getenv("PORT"); value != "" {
		return value
	}
	return getEnv("BACKEND_PORT", "8000")
}

// getUpstreamUserAgent 解析转发给上游的默认 User-Agent。
// 未设置该环境变量时使用内置默认值; 显式设置为空字符串则退回 Go 的默认 UA。
func getUpstreamUserAgent() string {
	if value, ok := os.LookupEnv("UPSTREAM_USER_AGENT"); ok {
		return value
	}
	return DefaultUpstreamUserAgent
}

// getWAFRetryUserAgent 解析命中 WAF 拦截页时重试使用的 User-Agent。
// 未设置该环境变量时使用内置的浏览器 UA; 显式设置为空字符串表示不做这个重试。
func getWAFRetryUserAgent() string {
	if value, ok := os.LookupEnv("WAF_RETRY_USER_AGENT"); ok {
		return value
	}
	return DefaultWAFRetryUserAgent
}

// getUpstreamWAFRetry 解析是否启用 "命中 WAF 拦截页后换 UA 重试一次"。
// 默认启用; 设置为 false/0/no/off 可以关掉。
func getUpstreamWAFRetry() bool {
	value := strings.ToLower(strings.TrimSpace(os.Getenv("UPSTREAM_WAF_RETRY")))
	switch value {
	case "":
		return true
	case "false", "0", "no", "off":
		return false
	default:
		return true
	}
}

// buildDatabaseURL 构建数据库连接字符串
func buildDatabaseURL() string {
	// 优先使用完整的DATABASE_URL
	if databaseURL := os.Getenv("DATABASE_URL"); databaseURL != "" {
		return databaseURL
	}

	// 否则从分离的环境变量构建
	dbHost := getEnv("DB_HOST", "localhost")
	dbPort := getEnv("DB_PORT", "3306")
	dbUser := getEnv("DB_USER", "root")
	dbPassword := getEnv("DB_PASSWORD", "password")
	dbName := getEnv("DB_NAME", "api_key_rotator")

	return fmt.Sprintf("%s:%s@tcp(%s:%s)/%s?charset=utf8mb4&parseTime=True&loc=Local",
		dbUser, dbPassword, dbHost, dbPort, dbName)
}

// getEnv 获取环境变量，如果不存在则返回默认值
func getEnv(key, defaultValue string) string {
	if value := os.Getenv(key); value != "" {
		return value
	}
	return defaultValue
}

// getEnvAsInt 获取环境变量并转换为整数，如果不存在或转换失败则返回默认值
func getEnvAsInt(key string, defaultValue int) int {
	if value := os.Getenv(key); value != "" {
		if intValue, err := strconv.Atoi(value); err == nil {
			return intValue
		}
	}
	return defaultValue
}

// getEnvAsBool 解析布尔环境变量, 支持 true/1/yes/on 与 false/0/no/off。
func getEnvAsBool(key string, defaultValue bool) bool {
	value := strings.ToLower(strings.TrimSpace(os.Getenv(key)))
	switch value {
	case "":
		return defaultValue
	case "true", "1", "yes", "on":
		return true
	case "false", "0", "no", "off":
		return false
	default:
		return defaultValue
	}
}

// detectDatabaseType 自动检测数据库类型
// 检测到MySQL相关环境变量则使用MySQL，否则默认使用SQLite
func detectDatabaseType() string {
	// 检查完整的数据库URL
	if os.Getenv("DATABASE_URL") != "" {
		databaseURL := os.Getenv("DATABASE_URL")
		if strings.Contains(databaseURL, "mysql") {
			return "mysql"
		}
	}

	// 检查MySQL特定的环境变量
	if os.Getenv("DB_HOST") != "" ||
		os.Getenv("DB_USER") != "" ||
		os.Getenv("MYSQL_DB_HOST") != "" ||
		os.Getenv("MYSQL_HOST") != "" {
		return "mysql"
	}

	// 默认使用SQLite
	return "sqlite"
}

// detectCacheType 自动检测缓存类型
// 检测到Redis相关环境变量则使用Redis，否则默认使用内存缓存
func detectCacheType() string {
	// 检查完整的Redis URL
	if os.Getenv("REDIS_URL") != "" {
		return "redis"
	}

	// 检查Redis特定的环境变量
	if os.Getenv("REDIS_HOST") != "" ||
		os.Getenv("REDIS_PORT") != "" {
		return "redis"
	}

	// 默认使用内存缓存
	return "memory"
}

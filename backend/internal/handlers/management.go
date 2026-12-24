package handlers

import (
	"fmt"
	"net/http"
	"strconv"

	"api-key-rotator/backend/internal/auth"
	"api-key-rotator/backend/internal/config"
	"api-key-rotator/backend/internal/dto"
	"api-key-rotator/backend/internal/egress"
	"api-key-rotator/backend/internal/infrastructure/cache"
	"api-key-rotator/backend/internal/infrastructure/database"
	"api-key-rotator/backend/internal/logger"
	"api-key-rotator/backend/internal/models"
	"api-key-rotator/backend/internal/services"
	"api-key-rotator/backend/internal/telemetry"
	"api-key-rotator/backend/internal/utils"

	"github.com/gin-gonic/gin"
)

// ManagementHandler 管理API处理器 - 使用接口抽象架构
type ManagementHandler struct {
	cfg         *config.Config
	dbRepo      database.Repository
	cacheClient cache.CacheInterface
	egress      *egress.Manager
}

// NewManagementHandler 创建管理处理器实例
func NewManagementHandler(cfg *config.Config, dbRepo database.Repository, cacheClient cache.CacheInterface) *ManagementHandler {
	return &ManagementHandler{
		cfg:         cfg,
		dbRepo:      dbRepo,
		cacheClient: cacheClient,
		egress:      egress.New(cfg),
	}
}

// GetAppConfig 获取应用配置
func (h *ManagementHandler) GetAppConfig(c *gin.Context) {
	response := dto.AppConfigResponse{
		ProxyPublicBaseURL: h.cfg.ProxyPublicBaseURL,
	}
	c.JSON(http.StatusOK, response)
}

// Login 处理登录
func (h *ManagementHandler) Login(c *gin.Context) {
	var loginReq dto.LoginRequest

	if err := c.ShouldBindJSON(&loginReq); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}

	// 从环境变量获取管理员凭据
	adminUsername := h.cfg.AdminUsername
	adminPassword := h.cfg.AdminPassword

	// 定长比较, 避免按字节比较泄露密码前缀
	if auth.ConstantTimeEquals(loginReq.Username, adminUsername) && auth.ConstantTimeEquals(loginReq.Password, adminPassword) {
		// 签发会话令牌: 后面的管理接口都靠它鉴权
		token, err := auth.GenerateToken(h.cfg.JWTSecret, adminUsername, auth.TokenTTL)
		if err != nil {
			c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to issue token", "success": false})
			return
		}
		c.JSON(http.StatusOK, gin.H{
			"message":    "Login successful",
			"success":    true,
			"token":      token,
			"expires_in": int(auth.TokenTTL.Seconds()),
		})
	} else {
		c.JSON(http.StatusUnauthorized, gin.H{
			"error":   "Invalid credentials",
			"success": false,
		})
	}
}

// CreateConfig 创建代理配置
func (h *ManagementHandler) CreateConfig(c *gin.Context) {
	var req dto.ProxyConfigCreate

	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// 创建代理配置
	config := &models.ProxyConfig{
		Name:           req.Name,
		Slug:           req.Slug,
		ConfigType:     req.ConfigType,
		APIKeyLocation: req.APIKeyLocation,
		APIKeyName:     req.APIKeyName,
		IsActive:       req.IsActive,
		Method:         req.Method,
		TargetURL:      req.TargetURL,
		TargetBaseURL:  req.TargetBaseURL,
		APIFormat:      req.APIFormat,
		OutputFormat:   req.OutputFormat,
		ExtraHeaders:   req.ExtraHeaders,
	}

	if err := h.dbRepo.CreateProxyConfig(config); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	response := dto.ToProxyConfigResponse(config)
	c.JSON(http.StatusCreated, response)
}

// GetAllConfigs 获取所有代理配置
func (h *ManagementHandler) GetAllConfigs(c *gin.Context) {
	configs, err := h.dbRepo.ListProxyConfigs()
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	// 转换为响应格式
	var response []dto.ProxyConfigResponse
	for _, config := range configs {
		response = append(response, dto.ToProxyConfigResponse(config))
	}

	c.JSON(http.StatusOK, response)
}

// GetConfigByID 根据ID获取代理配置
func (h *ManagementHandler) GetConfigByID(c *gin.Context) {
	idStr := c.Param("id")
	id64, err := strconv.ParseInt(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid ID"})
		return
	}
	id := uint(id64)

	config, err := h.dbRepo.GetProxyConfigByID(uint(id))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "Config not found"})
		return
	}

	response := dto.ToProxyConfigResponse(config)
	c.JSON(http.StatusOK, response)
}

// UpdateConfig 更新代理配置
func (h *ManagementHandler) UpdateConfig(c *gin.Context) {
	idStr := c.Param("id")
	id64, err := strconv.ParseInt(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid ID"})
		return
	}
	id := uint(id64)

	var req dto.ProxyConfigCreate
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// 获取现有配置
	config, err := h.dbRepo.GetProxyConfigByID(uint(id))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "Config not found"})
		return
	}

	// 更新字段
	config.Name = req.Name
	config.Slug = req.Slug
	config.ConfigType = req.ConfigType
	config.APIKeyLocation = req.APIKeyLocation
	config.APIKeyName = req.APIKeyName
	config.IsActive = req.IsActive
	config.Method = req.Method
	config.TargetURL = req.TargetURL
	config.TargetBaseURL = req.TargetBaseURL
	config.APIFormat = req.APIFormat
	config.OutputFormat = req.OutputFormat
	config.ExtraHeaders = req.ExtraHeaders

	if err := h.dbRepo.UpdateProxyConfig(config); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	response := dto.ToProxyConfigResponse(config)
	c.JSON(http.StatusOK, response)
}

// UpdateConfigStatus 更新代理配置状态
func (h *ManagementHandler) UpdateConfigStatus(c *gin.Context) {
	idStr := c.Param("id")
	id64, err := strconv.ParseInt(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid ID"})
		return
	}
	id := uint(id64)

	var req dto.ProxyConfigStatusUpdate
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// 获取现有配置
	config, err := h.dbRepo.GetProxyConfigByID(uint(id))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "Config not found"})
		return
	}

	// 更新状态
	config.IsActive = req.IsActive

	if err := h.dbRepo.UpdateProxyConfig(config); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	c.JSON(http.StatusOK, gin.H{"message": "Status updated successfully"})
}

// DeleteConfig 删除代理配置
func (h *ManagementHandler) DeleteConfig(c *gin.Context) {
	idStr := c.Param("id")
	id64, err := strconv.ParseInt(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid ID"})
		return
	}
	id := uint(id64)

	if err := h.dbRepo.DeleteProxyConfig(uint(id)); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	c.JSON(http.StatusOK, gin.H{"message": "Config deleted successfully"})
}

// GetKeysForConfig 获取配置的API密钥
func (h *ManagementHandler) GetKeysForConfig(c *gin.Context) {
	idStr := c.Param("id")
	id64, err := strconv.ParseInt(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid ID"})
		return
	}
	id := uint(id64)

	// 检查配置是否存在
	_, err = h.dbRepo.GetProxyConfigByID(uint(id))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "Config not found"})
		return
	}

	// 获取配置关联的API密钥
	var apiKeys []*models.APIKey
	err = h.dbRepo.GetDB().Where("proxy_config_id = ?", id).Order("id").Find(&apiKeys).Error
	if err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	// 返回脱敏后的API密钥列表
	out := make([]dto.APIKeyResponse, 0, len(apiKeys))
	for _, key := range apiKeys {
		out = append(out, dto.ToAPIKeyResponse(*key))
	}
	c.JSON(http.StatusOK, out)
}

// ExportAPIKeys 在校验管理员密码后导出指定配置的全部启用密钥。
func (h *ManagementHandler) ExportAPIKeys(c *gin.Context) {
	id, err := h.parseID(c)
	if err != nil {
		return
	}
	var req struct {
		Password string `json:"password"`
	}
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid request"})
		return
	}
	if !auth.ConstantTimeEquals(req.Password, h.cfg.AdminPassword) {
		c.JSON(http.StatusForbidden, gin.H{"error": "Re-authentication failed", "success": false})
		return
	}
	var config models.ProxyConfig
	if err := h.dbRepo.GetDB().First(&config, id).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "Config not found"})
		return
	}
	var keys []models.APIKey
	if err := h.dbRepo.GetDB().Where("proxy_config_id = ? AND is_active = ?", id, true).Order("id").Find(&keys).Error; err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to load API keys"})
		return
	}
	values := make([]string, 0, len(keys))
	for _, key := range keys {
		values = append(values, key.KeyValue)
	}
	telemetry.Default().RecordEvent(telemetry.Event{
		Level:   "warning",
		Kind:    "audit",
		Slug:    config.Slug,
		Message: fmt.Sprintf("Admin (%s) exported %d active key(s) for config '%s' (#%d) from %s", h.cfg.AdminUsername, len(values), config.Slug, id, c.ClientIP()),
	})
	c.Header("Cache-Control", "no-store")
	c.Header("Pragma", "no-cache")
	c.JSON(http.StatusOK, gin.H{"count": len(values), "keys": values})
}

// CreateAPIKeyForConfig 为配置创建API密钥
func (h *ManagementHandler) CreateAPIKeyForConfig(c *gin.Context) {
	idStr := c.Param("id")
	configID64, err := strconv.ParseInt(idStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid config ID"})
		return
	}
	configID := uint(configID64)

	var req dto.APIKeyCreate
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// 检查配置是否存在
	_, err = h.dbRepo.GetProxyConfigByID(uint(configID))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "Config not found"})
		return
	}

	// 创建API密钥
	apiKey := &models.APIKey{
		KeyValue:      req.KeyValue,
		IsActive:      req.IsActive,
		ProxyConfigID: int32(configID64),
	}

	if err := h.dbRepo.CreateAPIKey(apiKey); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	c.JSON(http.StatusCreated, dto.ToAPIKeyResponse(*apiKey))
}

// UpdateAPIKeyStatus 更新API密钥状态
func (h *ManagementHandler) UpdateAPIKeyStatus(c *gin.Context) {
	keyIDStr := c.Param("keyID")
	keyID64, err := strconv.ParseInt(keyIDStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid key ID"})
		return
	}
	keyID := uint(keyID64)

	var req dto.APIKeyStatusUpdate
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	// 获取现有API密钥
	apiKey, err := h.dbRepo.GetAPIKeyByID(uint(keyID))
	if err != nil {
		c.JSON(http.StatusNotFound, gin.H{"error": "API key not found"})
		return
	}

	// 更新状态
	apiKey.IsActive = req.IsActive

	if err := h.dbRepo.UpdateAPIKey(apiKey); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	// 重新启用 Key 时清除其冷却状态，避免继续被降权
	if req.IsActive && h.cacheClient != nil {
		rotator := services.NewKeyRotator(h.cfg, h.cacheClient, "Management")
		rotator.ClearCooldown(int32(apiKey.ProxyConfigID), apiKey.KeyValue)
	}

	c.JSON(http.StatusOK, gin.H{"message": "API key status updated successfully"})
}

// DeleteAPIKey 删除API密钥
func (h *ManagementHandler) DeleteAPIKey(c *gin.Context) {
	keyIDStr := c.Param("keyID")
	keyID64, err := strconv.ParseInt(keyIDStr, 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid key ID"})
		return
	}
	keyID := uint(keyID64)

	if err := h.dbRepo.DeleteAPIKey(uint(keyID)); err != nil {
		c.JSON(http.StatusInternalServerError, gin.H{"error": err.Error()})
		return
	}

	c.JSON(http.StatusOK, gin.H{"message": "API key deleted successfully"})
}

// BatchCreateAPIKeys 批量创建API密钥
func (h *ManagementHandler) BatchCreateAPIKeys(c *gin.Context) {
	id, err := h.parseID(c)
	if err != nil {
		return
	}

	var req dto.BatchAPIKeyCreate
	if err := c.ShouldBindJSON(&req); err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": err.Error()})
		return
	}

	var config models.ProxyConfig
	if err := h.dbRepo.GetDB().First(&config, id).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"detail": "ProxyConfig not found"})
		return
	}

	response := dto.BatchAPIKeyImportResponse{
		SuccessCount: 0,
		FailedCount:  0,
		SkippedCount: 0,
		FailedKeys:   []string{},
	}

	for _, key := range req.Keys {
		if key == "" {
			continue
		}

		// 检查key是否已存在（批量导入时静默处理重复key）
		var existingKey models.APIKey
		err := h.dbRepo.GetDB().Where("key_value = ? AND proxy_config_id = ?", key, id).First(&existingKey).Error
		if err == nil {
			// key已存在，静默跳过（不返回错误提示）
			logger.Infof("API key '%s' already exists for config %d, skipping", maskKey(key), id)
			response.SkippedCount++
			continue
		}

		apiKey := &models.APIKey{
			KeyValue:      key,
			IsActive:      true, // 默认启用
			ProxyConfigID: int32(id),
		}

		if err := h.dbRepo.GetDB().Create(apiKey).Error; err != nil {
			logger.Errorf("Failed to create API key '%s': %v", maskKey(key), err)
			response.FailedCount++
			response.FailedKeys = append(response.FailedKeys, utils.MaskAPIKeyDefault(key))
		} else {
			response.SuccessCount++
		}
	}

	c.JSON(http.StatusOK, response)
}

// ClearAllAPIKeys 一键清除指定配置的所有API密钥
func (h *ManagementHandler) ClearAllAPIKeys(c *gin.Context) {
	id, err := h.parseID(c)
	if err != nil {
		return
	}

	var config models.ProxyConfig
	if err := h.dbRepo.GetDB().First(&config, id).Error; err != nil {
		c.JSON(http.StatusNotFound, gin.H{"detail": "ProxyConfig not found"})
		return
	}

	// 统计要删除的key数量
	var count int64
	if err := h.dbRepo.GetDB().Model(&models.APIKey{}).Where("proxy_config_id = ?", id).Count(&count).Error; err != nil {
		logger.Errorf("Failed to count API keys for config %d: %v", id, err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to count API keys"})
		return
	}

	// 批量删除所有API密钥
	if err := h.dbRepo.GetDB().Where("proxy_config_id = ?", id).Delete(&models.APIKey{}).Error; err != nil {
		logger.Errorf("Failed to delete API keys for config %d: %v", id, err)
		c.JSON(http.StatusInternalServerError, gin.H{"error": "Failed to delete API keys"})
		return
	}

	logger.Infof("Successfully deleted %d API keys for config %d (%s)", count, id, config.Name)

	response := dto.ClearAllAPIKeysResponse{
		DeletedCount: int(count),
	}

	c.JSON(http.StatusOK, response)
}

// parseID 是一个辅助函数，用于从URL参数解析ID
func (h *ManagementHandler) parseID(c *gin.Context) (int32, error) {
	id64, err := strconv.ParseInt(c.Param("id"), 10, 32)
	if err != nil {
		c.JSON(http.StatusBadRequest, gin.H{"error": "Invalid ID"})
		return 0, err
	}
	return int32(id64), nil
}

// maskKey 隐藏API密钥的敏感部分，用于日志输出
func maskKey(key string) string {
	if len(key) < 10 {
		return "*****"
	}
	return key[:6] + "*****" + key[len(key)-4:]
}

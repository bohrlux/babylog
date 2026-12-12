package notifications

import (
	"bytes"
	"context"
	"crypto/hmac"
	"crypto/sha256"
	"encoding/base64"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"net/url"
	"strconv"
	"strings"
	"time"
	"unicode"
)

// defaultOutboundClient 构建带 10 秒超时且禁止自动跟随重定向的出站 HTTP 客户端，防止开放重定向绕过目标地址校验。
func defaultOutboundClient() *http.Client {
	return &http.Client{
		Timeout: 10 * time.Second,
		CheckRedirect: func(_ *http.Request, _ []*http.Request) error {
			return http.ErrUseLastResponse
		},
	}
}

// validateTargetURL 校验推送目标 URL 必须为合法 http/https、不含控制字符，且屏蔽云实例元数据地址（169.254.169.254）。
// 家庭自托管常部署在 NAS/局域网或反向代理之后，因此允许私网地址与显式端口。
func validateTargetURL(raw string) (string, error) {
	trimmed := strings.TrimSpace(raw)
	if trimmed == "" || len(trimmed) > maxURLLength {
		return "", &ValidationError{Message: "推送地址不能为空且不能超过 512 个字符"}
	}
	for _, r := range trimmed {
		if unicode.IsControl(r) || unicode.IsSpace(r) {
			return "", &ValidationError{Message: "推送地址不能包含空白或控制字符"}
		}
	}
	parsed, err := url.Parse(trimmed)
	if err != nil || parsed.Host == "" {
		return "", &ValidationError{Message: "请输入有效的 http 或 https 推送地址"}
	}
	scheme := strings.ToLower(parsed.Scheme)
	if scheme != "http" && scheme != "https" {
		return "", &ValidationError{Message: "推送地址仅支持 http 或 https 协议"}
	}
	host := strings.ToLower(parsed.Hostname())
	if host == "" || host == "169.254.169.254" || host == "metadata.google.internal" {
		return "", &ValidationError{Message: "该推送目标地址不被允许"}
	}
	return trimmed, nil
}

type messagePayload struct {
	Event    string
	Title    string
	Body     string
	BabyName string
	SentAt   string
}

func feishuSignature(secret string, timestampSec int64) (string, error) {
	stringToSign := fmt.Sprintf("%d\n%s", timestampSec, secret)
	mac := hmac.New(sha256.New, []byte(stringToSign))
	if _, err := mac.Write(nil); err != nil {
		return "", err
	}
	return base64.StdEncoding.EncodeToString(mac.Sum(nil)), nil
}

func buildProviderRequest(ctx context.Context, ch Channel, msg messagePayload, now time.Time) (*http.Request, error) {
	var bodyBytes []byte
	contentType := "application/json; charset=utf-8"
	headers := map[string]string{}

	switch ch.Provider {
	case ProviderWebhook:
		payload := map[string]string{
			"event":     msg.Event,
			"title":     msg.Title,
			"body":      msg.Body,
			"baby_name": msg.BabyName,
			"sent_at":   msg.SentAt,
		}
		var err error
		if bodyBytes, err = json.Marshal(payload); err != nil {
			return nil, err
		}
		if ch.Secret != "" {
			headers["Authorization"] = "Bearer " + ch.Secret
		}
	case ProviderBark:
		payload := map[string]string{
			"title": msg.Title,
			"body":  msg.Body,
			"group": "BabyLog",
		}
		var err error
		if bodyBytes, err = json.Marshal(payload); err != nil {
			return nil, err
		}
		if ch.Secret != "" {
			headers["Authorization"] = "Bearer " + ch.Secret
		}
	case ProviderNtfy:
		contentType = "text/plain; charset=utf-8"
		bodyBytes = []byte("【" + msg.Title + "】\n" + msg.Body)
		headers["Title"] = "BabyLog"
		if ch.Secret != "" {
			headers["Authorization"] = "Bearer " + ch.Secret
		}
	case ProviderWeCom:
		payload := map[string]any{
			"msgtype": "text",
			"text": map[string]string{
				"content": msg.Title + "\n" + msg.Body,
			},
		}
		var err error
		if bodyBytes, err = json.Marshal(payload); err != nil {
			return nil, err
		}
	case ProviderFeishu:
		payload := map[string]any{
			"msg_type": "text",
			"content": map[string]string{
				"text": msg.Title + "\n" + msg.Body,
			},
		}
		if ch.Secret != "" {
			ts := now.Unix()
			sig, err := feishuSignature(ch.Secret, ts)
			if err != nil {
				return nil, err
			}
			payload["timestamp"] = strconv.FormatInt(ts, 10)
			payload["sign"] = sig
		}
		var err error
		if bodyBytes, err = json.Marshal(payload); err != nil {
			return nil, err
		}
	default:
		return nil, &ValidationError{Message: "不支持的推送渠道类型"}
	}

	req, err := http.NewRequestWithContext(ctx, http.MethodPost, ch.TargetURL, bytes.NewReader(bodyBytes))
	if err != nil {
		return nil, err
	}
	req.Header.Set("Content-Type", contentType)
	req.Header.Set("User-Agent", "BabyLog-Notifications/1.0")
	for k, v := range headers {
		req.Header.Set(k, v)
	}
	return req, nil
}

// sendToChannel 向目标渠道发送单条通知，只返回脱敏后的中文错误描述（绝不回传目标 URL 或密钥）。
func sendToChannel(ctx context.Context, client *http.Client, ch Channel, msg messagePayload, now time.Time) error {
	if client == nil {
		client = defaultOutboundClient()
	}
	req, err := buildProviderRequest(ctx, ch, msg, now)
	if err != nil {
		return fmt.Errorf("构造推送请求失败")
	}
	resp, err := client.Do(req)
	if err != nil {
		return fmt.Errorf("推送连接失败或超时")
	}
	defer func() {
		_, _ = io.Copy(io.Discard, io.LimitReader(resp.Body, 4096))
		_ = resp.Body.Close()
	}()
	if resp.StatusCode < 200 || resp.StatusCode >= 300 {
		return fmt.Errorf("对方服务返回 HTTP %d", resp.StatusCode)
	}
	return nil
}

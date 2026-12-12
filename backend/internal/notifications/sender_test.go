package notifications

import (
	"context"
	"encoding/json"
	"io"
	"strings"
	"testing"
	"time"
)

func TestValidateTargetURL(t *testing.T) {
	valid := []string{
		"https://api.day.app/my-token",
		"http://192.168.1.10:8080/babylog",
		"https://qyapi.weixin.qq.com/cgi-bin/webhook/send?key=abc",
	}
	for _, raw := range valid {
		if _, err := validateTargetURL(raw); err != nil {
			t.Errorf("validateTargetURL(%q) 预期通过，实际报错：%v", raw, err)
		}
	}

	invalid := []struct {
		name string
		raw  string
	}{
		{"空地址", ""},
		{"超长地址", "https://example.com/" + strings.Repeat("a", maxURLLength)},
		{"含空格", "https://example.com/a b"},
		{"非HTTP协议", "file:///etc/passwd"},
		{"FTP协议", "ftp://example.com/hook"},
		{"云元数据IP", "http://169.254.169.254/latest/meta-data/"},
		{"GCP元数据域名", "http://metadata.google.internal/computeMetadata/v1/"},
	}
	for _, tc := range invalid {
		t.Run(tc.name, func(t *testing.T) {
			if _, err := validateTargetURL(tc.raw); err == nil {
				t.Errorf("%s: 预期返回 ValidationError", tc.name)
			}
		})
	}
}

func TestBuildProviderRequest(t *testing.T) {
	now := time.Date(2026, 11, 23, 2, 0, 0, 0, time.UTC)
	msg := messagePayload{
		Event:    "test",
		Title:    "测试标题",
		Body:     "测试正文",
		BabyName: "小汤圆",
		SentAt:   "2026-11-23T02:00:00Z",
	}

	t.Run("webhook携带Bearer密钥", func(t *testing.T) {
		ch := Channel{Provider: ProviderWebhook, TargetURL: "https://example.com/hook", Secret: "tok-123"}
		req, err := buildProviderRequest(context.Background(), ch, msg, now)
		if err != nil {
			t.Fatalf("unexpected err: %v", err)
		}
		if got := req.Header.Get("Authorization"); got != "Bearer tok-123" {
			t.Fatalf("预期 Bearer tok-123，实际 %q", got)
		}
		raw, _ := io.ReadAll(req.Body)
		var decoded map[string]string
		if err := json.Unmarshal(raw, &decoded); err != nil || decoded["baby_name"] != "小汤圆" {
			t.Fatalf("webhook JSON 载荷异常：%s", string(raw))
		}
	})

	t.Run("bark载荷格式", func(t *testing.T) {
		ch := Channel{Provider: ProviderBark, TargetURL: "https://api.day.app/key"}
		req, err := buildProviderRequest(context.Background(), ch, msg, now)
		if err != nil {
			t.Fatalf("unexpected err: %v", err)
		}
		raw, _ := io.ReadAll(req.Body)
		var decoded map[string]string
		if err := json.Unmarshal(raw, &decoded); err != nil || decoded["title"] != "测试标题" || decoded["group"] != "BabyLog" {
			t.Fatalf("bark JSON 载荷异常：%s", string(raw))
		}
	})

	t.Run("ntfy文本与Title头", func(t *testing.T) {
		ch := Channel{Provider: ProviderNtfy, TargetURL: "https://ntfy.sh/topic", Secret: "ntfy-sec"}
		req, err := buildProviderRequest(context.Background(), ch, msg, now)
		if err != nil {
			t.Fatalf("unexpected err: %v", err)
		}
		if req.Header.Get("Title") != "BabyLog" || req.Header.Get("Authorization") != "Bearer ntfy-sec" {
			t.Fatalf("ntfy 请求头异常：%+v", req.Header)
		}
		raw, _ := io.ReadAll(req.Body)
		if string(raw) != "【测试标题】\n测试正文" {
			t.Fatalf("ntfy 正文异常：%q", string(raw))
		}
	})

	t.Run("企微文本机器人", func(t *testing.T) {
		ch := Channel{Provider: ProviderWeCom, TargetURL: "https://qyapi.weixin.qq.com/hook"}
		req, err := buildProviderRequest(context.Background(), ch, msg, now)
		if err != nil {
			t.Fatalf("unexpected err: %v", err)
		}
		raw, _ := io.ReadAll(req.Body)
		var decoded map[string]any
		if err := json.Unmarshal(raw, &decoded); err != nil || decoded["msgtype"] != "text" {
			t.Fatalf("企微载荷异常：%s", string(raw))
		}
	})

	t.Run("飞书带HMAC签名", func(t *testing.T) {
		ch := Channel{Provider: ProviderFeishu, TargetURL: "https://open.feishu.cn/hook", Secret: "feishu-sec"}
		req, err := buildProviderRequest(context.Background(), ch, msg, now)
		if err != nil {
			t.Fatalf("unexpected err: %v", err)
		}
		raw, _ := io.ReadAll(req.Body)
		var decoded map[string]any
		if err := json.Unmarshal(raw, &decoded); err != nil || decoded["msg_type"] != "text" || decoded["sign"] == "" || decoded["timestamp"] == "" {
			t.Fatalf("飞书载荷异常：%s", string(raw))
		}
	})
}

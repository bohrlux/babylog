package records

import "strings"

// strPtr 返回字符串字面量或局部变量的指针（Go 不允许直接对字面量取地址 `&"direct"`）。
func strPtr(s string) *string { return &s }

// intPtrVal 返回整数值的指针，供默认值、预测与 Entry Guard 等同包模块共享。
func intPtrVal(v int) *int { return &v }

// floatPtrVal 返回浮点值的指针，供体温基线与 Entry Guard 等同包模块共享。
func floatPtrVal(v float64) *float64 { return &v }

// derefStr 安全解引用可选字符串指针，nil 返回空串。
func derefStr(p *string) string {
	if p == nil {
		return ""
	}
	return *p
}

// normalizeTextKey 对自由文本执行去首尾空白与小写归一化，供去重与频次聚合复用。
func normalizeTextKey(raw string) string {
	return strings.ToLower(strings.TrimSpace(raw))
}

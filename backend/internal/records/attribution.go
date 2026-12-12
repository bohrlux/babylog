package records

import (
	"context"
	"gorm.io/gorm"
)

type actorKey struct{}
type recordActor struct {
	id   int64
	name string
}

// WithActor 仅由已认证HTTP边界注入实际操作者，业务载荷不能伪造身份。
func WithActor(ctx context.Context, id int64, name string) context.Context {
	return context.WithValue(ctx, actorKey{}, recordActor{id, name})
}

// Attribution 保存记录来源快照；旧数据无创建人保持NULL，不推断其照护者。
type Attribution struct {
	CreatedByID *int64  `json:"-"`
	CreatedBy   *string `json:"created_by"`
	UpdatedByID *int64  `json:"-"`
	UpdatedBy   *string `json:"updated_by"`
}

// BeforeCreate 在同一记录事务中写入认证来源，计时及提醒生成记录也复用此钩子。
func (a *Attribution) BeforeCreate(tx *gorm.DB) error {
	actor, ok := tx.Statement.Context.Value(actorKey{}).(recordActor)
	if ok && actor.id > 0 {
		a.CreatedByID = &actor.id
		a.CreatedBy = &actor.name
		a.UpdatedByID = &actor.id
		a.UpdatedBy = &actor.name
	}
	return nil
}

// MarkEditor 在更新记录事务中同步最后修改人身份，供记录与相关子领域表共用。
func (a *Attribution) MarkEditor(ctx context.Context) {
	actor, ok := ctx.Value(actorKey{}).(recordActor)
	if ok && actor.id > 0 {
		a.UpdatedByID = &actor.id
		a.UpdatedBy = &actor.name
	}
}

package baby

import (
	"context"
	"errors"
	"strings"
	"time"

	"github.com/nt1r/babylog/backend/internal/timeutil"
	"gorm.io/gorm"
)

// ErrPermission 表示可见宝宝上的操作超出授权范围。
var ErrPermission = errors.New("当前照护权限不允许此操作")

// ErrInvitationConflict 表示邀请已经失效、处理或与既有授权冲突。
var ErrInvitationConflict = errors.New("邀请状态已变化或无法使用，请刷新后重试")

// Caregiver 是一个宝宝上的明确授权；owner始终来自原档案归属。
type Caregiver struct {
	BabyID   int64  `json:"-" gorm:"primaryKey"`
	UserID   int64  `json:"user_id" gorm:"primaryKey"`
	Role     string `json:"role"`
	Username string `json:"username" gorm:"->;-:migration"`
}

// TableName 指定逐宝宝授权表。
func (Caregiver) TableName() string { return "baby_caregivers" }

// CareInvitation 定向给已注册用户，不需要公开可转发凭据。
type CareInvitation struct {
	ID         int64  `json:"id" gorm:"primaryKey;autoIncrement"`
	BabyID     int64  `json:"baby_id"`
	InviterID  int64  `json:"-"`
	TargetID   int64  `json:"-"`
	Role       string `json:"role"`
	Status     string `json:"status"`
	ExpiresAt  string `json:"expires_at"`
	CreatedAt  string `json:"created_at"`
	BabyName   string `json:"baby_name" gorm:"->;-:migration"`
	TargetName string `json:"target_name" gorm:"->;-:migration"`
}

// LockAccess 将单进程宝宝请求与接受邀请串行化，撤回返回后不能再提交已校验的旧权限写入。
func (s *Store) LockAccess() func() { s.accessMu.Lock(); return s.accessMu.Unlock }

func accessibleProfiles(db *gorm.DB, userID int64) *gorm.DB {
	return db.Model(&Profile{}).Select("baby_profiles.*, CASE WHEN baby_profiles.user_id = ? THEN 'owner' ELSE bc.role END AS access_role", userID).
		Joins("LEFT JOIN baby_caregivers bc ON bc.baby_id = baby_profiles.id AND bc.user_id = ?", userID).
		Where("baby_profiles.user_id = ? OR bc.user_id = ?", userID, userID)
}
func canManage(role string) bool { return role == "owner" || role == "manager" }

// AllowsAction 是所有宝宝HTTP入口的权限矩阵；未知写入路径默认要求管理权限。
func AllowsAction(role, method, path string) bool {
	if role != "owner" && role != "manager" && role != "recorder" && role != "viewer" {
		return false
	}
	if path == "/notifications" || strings.HasPrefix(path, "/notifications/") {
		return canManage(role)
	}
	if method == "GET" || method == "HEAD" {
		return true
	}
	if path == "" {
		if method == "DELETE" {
			return role == "owner"
		}
		return canManage(role)
	}
	if strings.HasPrefix(path, "/caregivers") || strings.HasPrefix(path, "/invitations") || path == "/vaccines/default-clinic" {
		return canManage(role)
	}
	for _, prefix := range []string{"/records", "/vaccines", "/reminders", "/sleep-session", "/breastfeeding-session", "/milk-stash", "/milestones", "/checkups"} {
		if path == prefix || strings.HasPrefix(path, prefix+"/") {
			return role != "viewer"
		}
	}
	return canManage(role)
}

func requireManager(tx *gorm.DB, userID, babyID int64) error {
	var p Profile
	if err := accessibleProfiles(tx, userID).Where("baby_profiles.id = ?", babyID).Take(&p).Error; err != nil {
		if errors.Is(err, gorm.ErrRecordNotFound) {
			return ErrNotFound
		}
		return err
	}
	if !canManage(p.AccessRole) {
		return ErrPermission
	}
	return nil
}

// Caregivers 返回可见宝宝的照护者名称与角色，包含不可移除的建档账号。
func (s *Store) Caregivers(ctx context.Context, userID, babyID int64) ([]Caregiver, error) {
	p, err := s.GetByIDForUser(ctx, userID, babyID)
	if err != nil {
		return nil, err
	}
	if p == nil {
		return nil, ErrNotFound
	}
	var members []Caregiver
	// cross-table: baby_profiles/users用于列出原归属和逐宝宝授权人的公开名称，不读取认证字段。
	err = s.db.WithContext(ctx).Raw("SELECT p.id AS baby_id, p.user_id, 'owner' AS role, u.username FROM baby_profiles p JOIN users u ON u.id=p.user_id WHERE p.id=? UNION ALL SELECT c.baby_id,c.user_id,c.role,u.username FROM baby_caregivers c JOIN users u ON u.id=c.user_id WHERE c.baby_id=?", babyID, babyID).Scan(&members).Error
	return members, err
}

// Invitations 查询本人收到或指定宝宝发出的邀请，名称仅向涉及的主体展示。
func (s *Store) Invitations(ctx context.Context, userID, babyID int64) ([]CareInvitation, error) {
	query := s.db.WithContext(ctx).Model(&CareInvitation{}).Select("care_invitations.*, p.nickname AS baby_name, u.username AS target_name").Joins("JOIN baby_profiles p ON p.id=care_invitations.baby_id").Joins("JOIN users u ON u.id=care_invitations.target_id")
	if babyID > 0 {
		if err := requireManager(s.db.WithContext(ctx), userID, babyID); err != nil {
			return nil, err
		}
		query = query.Where("care_invitations.baby_id = ?", babyID)
	} else {
		query = query.Where("target_id = ?", userID)
	}
	var result []CareInvitation
	err := query.Where("status = ? AND expires_at > ?", "pending", timeutil.FormatUTC(s.now())).Order("care_invitations.id DESC").Limit(100).Find(&result).Error
	if result == nil {
		result = []CareInvitation{}
	}
	return result, err
}

// Invite 创建七天有效的指定账号邀请，既有成员与活动邀请不得重复添加。
func (s *Store) Invite(ctx context.Context, userID, babyID int64, username, role string) (*CareInvitation, error) {
	username = strings.TrimSpace(username)
	if len(username) == 0 || len(username) > 128 || (role != "manager" && role != "recorder" && role != "viewer") {
		return nil, &ValidationError{Message: "请填写账号并选择有效照护权限"}
	}
	var invitation CareInvitation
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireManager(tx, userID, babyID); err != nil {
			return err
		}
		var target struct{ ID int64 }
		if err := tx.Table("users").Select("id").Where("username_normalized = ? AND disabled = ?", strings.ToLower(username), false).Take(&target).Error; err != nil { // cross-table: 定向邀请只定位可用账号ID，不读取认证字段。
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return &ValidationError{Message: "无法邀请该账号，请核对账号是否可用"}
			}
			return err
		}
		p, err := s.profileFromTx(tx, target.ID, babyID)
		if err != nil {
			return err
		}
		if p != nil {
			return ErrInvitationConflict
		}
		var pending, total int64
		if err := tx.Model(&CareInvitation{}).Where("baby_id = ? AND status = ? AND expires_at > ?", babyID, "pending", timeutil.FormatUTC(s.now())).Count(&total).Error; err != nil {
			return err
		}
		if total >= 20 {
			return &ValidationError{Message: "未处理邀请已达20条，请先取消过期事项"}
		}
		if err := tx.Model(&CareInvitation{}).Where("baby_id = ? AND target_id = ? AND status = ? AND expires_at > ?", babyID, target.ID, "pending", timeutil.FormatUTC(s.now())).Count(&pending).Error; err != nil {
			return err
		}
		if pending > 0 {
			return ErrInvitationConflict
		}
		invitation = CareInvitation{BabyID: babyID, InviterID: userID, TargetID: target.ID, Role: role, Status: "pending", CreatedAt: timeutil.FormatUTC(s.now()), ExpiresAt: timeutil.FormatUTC(s.now().Add(7 * 24 * time.Hour))}
		return tx.Create(&invitation).Error
	})
	return &invitation, err
}

func (s *Store) profileFromTx(tx *gorm.DB, userID, babyID int64) (*Profile, error) {
	var p Profile
	err := accessibleProfiles(tx, userID).Where("baby_profiles.id = ?", babyID).Take(&p).Error
	if errors.Is(err, gorm.ErrRecordNotFound) {
		return nil, nil
	}
	return &p, err
}

// AcceptInvitation 对已处理邀请只回读，不重新建立被撤回的成员关系。
func (s *Store) AcceptInvitation(ctx context.Context, userID, id int64) (string, error) {
	release := s.LockAccess()
	defer release()
	state := "accepted"
	err := s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		var in CareInvitation
		if err := tx.Where("id = ? AND target_id = ?", id, userID).First(&in).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if in.Status == "accepted" {
			p, err := s.profileFromTx(tx, userID, in.BabyID)
			if err != nil {
				return err
			}
			if p == nil {
				state = "revoked"
			}
			return nil
		}
		if in.Status != "pending" || in.ExpiresAt <= timeutil.FormatUTC(s.now()) {
			return ErrInvitationConflict
		}
		if err := requireManager(tx, in.InviterID, in.BabyID); err != nil {
			return ErrInvitationConflict
		}
		var active int64
		if err := tx.Table("users").Where("id = ? AND disabled = ?", in.InviterID, false).Count(&active).Error; err != nil { // cross-table: 接受时核对邀请者仍启用，不读取认证字段。
			return err
		}
		if active != 1 {
			return ErrInvitationConflict
		}
		p, err := s.profileFromTx(tx, userID, in.BabyID)
		if err != nil {
			return err
		}
		if p != nil {
			return ErrInvitationConflict
		}
		var count int64
		if err := tx.Model(&Caregiver{}).Where("baby_id = ?", in.BabyID).Count(&count).Error; err != nil {
			return err
		}
		if count >= 20 {
			return &ValidationError{Message: "照护者已达20人"}
		}
		if err := tx.Create(&Caregiver{BabyID: in.BabyID, UserID: userID, Role: in.Role}).Error; err != nil {
			return err
		}
		return tx.Model(&in).Update("status", "accepted").Error
	})
	return state, err
}

// CancelInvitation 仅管理者可取消未处理邀请，已取消操作可重复执行。
func (s *Store) CancelInvitation(ctx context.Context, userID, babyID, id int64) error {
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireManager(tx, userID, babyID); err != nil {
			return err
		}
		var in CareInvitation
		if err := tx.Where("id = ? AND baby_id = ?", id, babyID).First(&in).Error; err != nil {
			if errors.Is(err, gorm.ErrRecordNotFound) {
				return ErrNotFound
			}
			return err
		}
		if in.Status == "accepted" {
			return ErrInvitationConflict
		}
		return tx.Model(&in).Update("status", "cancelled").Error
	})
}

// RemoveCaregiver 移除显式授权并取消此人尚未接受的发出邀请，原owner不受影响。
func (s *Store) RemoveCaregiver(ctx context.Context, userID, babyID, targetID int64) error {
	if targetID <= 0 {
		return &ValidationError{Message: "照护者编号无效"}
	}
	return s.db.WithContext(ctx).Transaction(func(tx *gorm.DB) error {
		if err := requireManager(tx, userID, babyID); err != nil {
			return err
		}
		var p Profile
		if err := tx.First(&p, babyID).Error; err != nil {
			return err
		}
		if p.UserID == targetID {
			return ErrPermission
		}
		if err := tx.Where("baby_id = ? AND user_id = ?", babyID, targetID).Delete(&Caregiver{}).Error; err != nil {
			return err
		}
		return tx.Model(&CareInvitation{}).Where("baby_id = ? AND inviter_id = ? AND status = ?", babyID, targetID, "pending").Update("status", "cancelled").Error
	})
}

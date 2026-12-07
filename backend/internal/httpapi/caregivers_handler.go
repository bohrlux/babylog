package httpapi

import (
	"errors"
	"github.com/gin-gonic/gin"
	"github.com/nt1r/babylog/backend/internal/baby"
	"log/slog"
	"net/http"
)

func caregiverError(c *gin.Context, logger *slog.Logger, err error) {
	if errors.Is(err, baby.ErrPermission) {
		c.JSON(http.StatusForbidden, gin.H{"error": err.Error(), "code": "BABY_READ_ONLY"})
		return
	}
	if errors.Is(err, baby.ErrInvitationConflict) {
		c.JSON(http.StatusConflict, gin.H{"error": err.Error()})
		return
	}
	writeAPIError(c, logger, "caregivers", err)
}

func registerInvitationInbox(group *gin.RouterGroup, store *baby.Store, logger *slog.Logger) {
	group.GET("/care-invitations", func(c *gin.Context) {
		user, ok := mustAuthUser(c)
		if !ok {
			return
		}
		items, err := store.Invitations(c.Request.Context(), user.ID, 0)
		if err != nil {
			caregiverError(c, logger, err)
			return
		}
		c.JSON(200, gin.H{"invitations": items})
	})
	group.POST("/care-invitations/:id/accept", func(c *gin.Context) {
		user, ok := mustAuthUser(c)
		if !ok {
			return
		}
		id, ok := parseIDParam(c)
		if !ok {
			return
		}
		state, err := store.AcceptInvitation(c.Request.Context(), user.ID, id)
		if err != nil {
			caregiverError(c, logger, err)
			return
		}
		c.JSON(200, gin.H{"state": state})
	})
}

func registerCaregiverRoutes(group *gin.RouterGroup, store *baby.Store, logger *slog.Logger) {
	group.GET("/caregivers", func(c *gin.Context) {
		user, ok := mustAuthUser(c)
		if !ok {
			return
		}
		id, ok := mustBabyID(c)
		if !ok {
			return
		}
		items, err := store.Caregivers(c.Request.Context(), user.ID, id)
		if err != nil {
			caregiverError(c, logger, err)
			return
		}
		c.JSON(200, gin.H{"caregivers": items})
	})
	group.GET("/invitations", func(c *gin.Context) {
		user, ok := mustAuthUser(c)
		if !ok {
			return
		}
		id, ok := mustBabyID(c)
		if !ok {
			return
		}
		items, err := store.Invitations(c.Request.Context(), user.ID, id)
		if err != nil {
			caregiverError(c, logger, err)
			return
		}
		c.JSON(200, gin.H{"invitations": items})
	})
	group.POST("/invitations", func(c *gin.Context) {
		user, ok := mustAuthUser(c)
		if !ok {
			return
		}
		id, ok := mustBabyID(c)
		if !ok {
			return
		}
		var input struct {
			Username string `json:"username"`
			Role     string `json:"role"`
		}
		if status, msg := decodeJSONBody(c, &input); status != 0 {
			c.JSON(status, gin.H{"error": msg})
			return
		}
		invitation, err := store.Invite(c.Request.Context(), user.ID, id, input.Username, input.Role)
		if err != nil {
			caregiverError(c, logger, err)
			return
		}
		c.JSON(201, gin.H{"invitation": invitation})
	})
	group.POST("/invitations/:id/cancel", func(c *gin.Context) {
		user, ok := mustAuthUser(c)
		if !ok {
			return
		}
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		id, ok := parseIDParam(c)
		if !ok {
			return
		}
		if err := store.CancelInvitation(c.Request.Context(), user.ID, babyID, id); err != nil {
			caregiverError(c, logger, err)
			return
		}
		c.JSON(200, gin.H{"cancelled": true})
	})
	group.DELETE("/caregivers/:id", func(c *gin.Context) {
		user, ok := mustAuthUser(c)
		if !ok {
			return
		}
		babyID, ok := mustBabyID(c)
		if !ok {
			return
		}
		id, ok := parseIDParam(c)
		if !ok {
			return
		}
		if err := store.RemoveCaregiver(c.Request.Context(), user.ID, babyID, id); err != nil {
			caregiverError(c, logger, err)
			return
		}
		c.JSON(200, gin.H{"removed": true})
	})
}

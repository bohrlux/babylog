package baby

import "testing"

func TestCaregiverActionMatrix(t *testing.T) {
	for _, role := range []string{"owner", "manager", "recorder", "viewer", "invalid"} {
		for _, method := range []string{"GET", "POST", "PUT", "DELETE"} {
			for _, path := range []string{"", "/records/feeding", "/records/batch", "/records/operations/:operationId", "/vaccines/1", "/reminders/1/handle", "/sleep-session/1/finish", "/breastfeeding-session/1", "/export/xlsx", "/caregivers/1", "/invitations", "/vaccines/default-clinic"} {
				want := role != "invalid"
				if method != "GET" {
					switch path {
					case "":
						if method == "DELETE" {
							want = role == "owner"
						} else {
							want = role == "owner" || role == "manager"
						}
					case "/caregivers/1", "/invitations", "/vaccines/default-clinic", "/export/xlsx":
						want = role == "owner" || role == "manager"
					default:
						want = role == "owner" || role == "manager" || role == "recorder"
					}
				}
				if got := AllowsAction(role, method, path); got != want {
					t.Fatalf("权限矩阵错误：%s %s %s，实际%v", role, method, path, got)
				}
			}
		}
	}
}

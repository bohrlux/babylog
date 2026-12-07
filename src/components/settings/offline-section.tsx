import { Link } from '@tanstack/react-router';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';

export function SettingsOfflineSection() {
  return (
    <Card>
      <CardHeader>
        <CardTitle>本机暂存</CardTitle>
        <CardDescription>网络中断时继续记录，联网并核对账号后同步。共享设备请勿开启。</CardDescription>
      </CardHeader>
      <CardContent>
        <Button variant="outline" render={<Link to="/offline" />} nativeButton={false}>
          管理本机暂存
        </Button>
      </CardContent>
    </Card>
  );
}

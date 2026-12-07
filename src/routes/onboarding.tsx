import { createFileRoute, Link, Navigate, useNavigate } from '@tanstack/react-router';
import { AlertCircle, Baby } from 'lucide-react';
import { type FormEvent, useEffect, useRef, useState } from 'react';
import { ThemeSwitcher } from '@/components/app-shell/theme-switcher';
import { UserMenu } from '@/components/app-shell/user-menu';
import { BabyProfileFormFields } from '@/components/baby/baby-profile-form-fields';
import { BrandMark } from '@/components/brand/brand-mark';
import { LittleMoments } from '@/components/brand/little-moments';
import { Alert, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader } from '@/components/ui/card';
import { Spinner } from '@/components/ui/spinner';
import { toast } from '@/components/ui/toast';
import {
  type BabyFormValidationErrors,
  type BabyProfileDraft,
  createBabyProfileDraft,
  useBabiesQuery,
  useCreateBabyMutation,
  validateBabyProfileForm,
} from '@/lib/baby';
import { formatLocalDateKey } from '@/lib/time';
import { useAuthStore } from '@/stores/auth';

export const Route = createFileRoute('/onboarding')({
  component: OnboardingPage,
});

function OnboardingPage() {
  const navigate = useNavigate();
  const user = useAuthStore((state) => state.user);
  const restoring = useAuthStore((state) => state.restoring);

  const babiesQuery = useBabiesQuery(Boolean(user) && !restoring && !user?.must_change_password);
  const createBaby = useCreateBabyMutation();

  const todayStr = formatLocalDateKey(new Date());
  const [draft, setDraft] = useState<BabyProfileDraft>(() => createBabyProfileDraft(null, todayStr));
  const [showOptional, setShowOptional] = useState(false);
  const [submitError, setSubmitError] = useState('');
  const [fieldErrors, setFieldErrors] = useState<BabyFormValidationErrors>({});
  // 同步防重入锁：POST /api/babies 允许同户重名，防止首次建档连点重复创建宝宝档案。
  const submitLockRef = useRef(false);

  useEffect(() => {
    document.title = '创建宝宝档案 · BabyLog';
  }, []);

  if (restoring || (user && !user.must_change_password && babiesQuery.isLoading)) {
    return (
      <div className="flex min-h-svh items-center justify-center bg-background">
        <Spinner className="size-6 text-primary" />
      </div>
    );
  }

  if (!user) {
    return <Navigate to="/login" search={{ redirect: '/onboarding' }} replace />;
  }

  if (user.must_change_password) {
    return <Navigate to="/change-password" replace />;
  }

  if (babiesQuery.data && babiesQuery.data.length > 0) {
    return <Navigate to="/dashboard" replace />;
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (submitLockRef.current || createBaby.isPending) return;

    const { payload, errors } = validateBabyProfileForm({ ...draft, todayStr });
    if (!payload) {
      if (errors.birthWeight || errors.birthHeight) {
        setShowOptional(true);
      }
      setFieldErrors(errors);
      return;
    }

    submitLockRef.current = true;
    setSubmitError('');
    setFieldErrors({});
    try {
      const created = await createBaby.mutateAsync(payload);
      toast.success(`欢迎 ${created.nickname}`, '宝宝档案已创建，开始记录成长日常吧。');
      await navigate({ to: '/dashboard', replace: true });
    } catch (cause) {
      setSubmitError(cause instanceof Error ? cause.message : '创建档案失败，请稍后重试。');
    } finally {
      submitLockRef.current = false;
    }
  }

  return (
    <div className="mx-auto flex min-h-svh max-w-[1360px] flex-col px-5 pt-[calc(env(safe-area-inset-top)+1.5rem)] pb-[calc(env(safe-area-inset-bottom)+1.5rem)] sm:px-10 md:px-16 md:pt-9">
      <header className="flex items-center justify-between gap-2">
        <div className="flex items-center gap-3 text-primary">
          <BrandMark className="size-9" />
          <span className="text-xl leading-none font-bold tracking-tight text-foreground">
            Baby<span className="font-medium">Log</span>
          </span>
        </div>
        <div className="flex items-center gap-1.5">
          <ThemeSwitcher showTooltip={false} />
          <UserMenu />
        </div>
      </header>

      <main className="mx-auto grid w-full max-w-[1040px] flex-1 grid-cols-1 items-center gap-10 py-6 md:grid-cols-[minmax(0,1fr)_minmax(0,1.05fr)] md:gap-14">
        <section className="hidden flex-col gap-4 md:flex">
          <h2 className="text-[clamp(30px,3vw,42px)] leading-[1.35] font-semibold tracking-tight">
            为宝宝建立
            <br />
            <span className="text-primary">专属成长档案。</span>
          </h2>
          <p className="text-[15px] leading-[1.75] text-muted-foreground">
            填写小名与出生日期后，看板会自动计算宝宝月龄与天数，陪你记录每一天的变化。
          </p>
          <LittleMoments className="mt-2 max-w-80" />
        </section>

        <Card className="mx-auto w-full max-w-[460px] gap-0 rounded-card border-border/75 p-6 shadow-card sm:p-8">
          <CardHeader className="mb-6 gap-2 p-0">
            <div className="flex items-center gap-2.5">
              <span className="flex size-9 items-center justify-center rounded-xl bg-primary/12 text-primary">
                <Baby className="size-5" strokeWidth={1.8} />
              </span>
              <h1 className="text-xl font-semibold tracking-tight sm:text-2xl">创建宝宝档案</h1>
            </div>
            <CardDescription>填写宝宝的基本信息即可开始记录，后续随时可在设置中修改。</CardDescription>
          </CardHeader>

          <CardContent className="p-0">
            <Link to="/settings" className="mb-4 block text-sm text-primary underline">
              已有照护邀请？前往设置接受
            </Link>
            <form onSubmit={handleSubmit} noValidate className="flex flex-col gap-5">
              <BabyProfileFormFields
                idPrefix="baby"
                draft={draft}
                errors={fieldErrors}
                todayStr={todayStr}
                disabled={createBaby.isPending}
                layout="stacked"
                genderStyle="cards"
                nicknameLabel="宝宝昵称 / 小名"
                nicknamePlaceholder="例如：小汤圆、团子"
                optionalCollapsible
                showOptional={showOptional}
                onToggleOptional={() => setShowOptional((v) => !v)}
                onChange={(patch) => setDraft((prev) => ({ ...prev, ...patch }))}
                onClearError={(field) => setFieldErrors((prev) => ({ ...prev, [field]: undefined }))}
              />

              {submitError ? (
                <Alert variant="destructive">
                  <AlertCircle className="size-4" aria-hidden="true" />
                  <AlertTitle>{submitError}</AlertTitle>
                </Alert>
              ) : null}

              <Button type="submit" size="lg" disabled={createBaby.isPending} className="h-12 w-full rounded-xl">
                {createBaby.isPending ? <Spinner className="size-4" aria-hidden="true" role="presentation" /> : null}
                {createBaby.isPending ? '正在创建…' : '开启成长记录'}
              </Button>
            </form>
          </CardContent>
        </Card>
      </main>
    </div>
  );
}

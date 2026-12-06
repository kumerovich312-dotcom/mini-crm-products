"use client";

import Link from "next/link";
import { useState } from "react";
import { useRouter } from "next/navigation";
import { BarChart3, Loader2 } from "lucide-react";

import { Button } from "@/components/ui/button";
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from "@/components/ui/card";
import { Input } from "@/components/ui/input";
import { signIn } from "@/lib/auth/client";
import { logAppError } from "@/lib/errors";

export default function LoginPage() {
  const router = useRouter();
  const [login, setLogin] = useState("");
  const [password, setPassword] = useState("");
  const [error, setError] = useState<string | null>(null);
  const [isLoading, setIsLoading] = useState(false);

  async function handleLogin(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setError(null);
    setIsLoading(true);

    const { error: signInError } = await signIn({
      login: login.trim(),
      password,
    });

    setIsLoading(false);

    if (signInError) {
      logAppError("Login auth error", signInError);
      setError(signInError);
      return;
    }

    router.push("/dashboard");
    router.refresh();
  }

  return (
    <main className="flex min-h-dvh items-center justify-center bg-slate-50 px-3 py-6 sm:px-4">
      <Card className="w-full max-w-md">
        <CardHeader className="space-y-4">
          <div className="flex size-11 items-center justify-center rounded-lg bg-primary text-primary-foreground">
            <BarChart3 className="size-6" />
          </div>
          <div>
            <CardTitle className="text-xl">Вход в Мини-CRM</CardTitle>
            <CardDescription>Сотрудники входят по номеру телефона, владелец — по email.</CardDescription>
          </div>
        </CardHeader>
        <CardContent>
          <form className="space-y-4" onSubmit={(event) => void handleLogin(event)}>
            {error ? <div className="rounded-md bg-red-50 p-3 text-sm text-red-700">{error}</div> : null}
            <Input
              value={login}
              placeholder="Телефон или email"
              autoComplete="username"
              onChange={(event) => setLogin(event.target.value)}
            />
            <Input
              value={password}
              placeholder="Пароль"
              type="password"
              autoComplete="current-password"
              onChange={(event) => setPassword(event.target.value)}
            />
            <Button className="w-full" disabled={isLoading}>
              {isLoading ? <Loader2 className="animate-spin" /> : null}
              Войти
            </Button>
          </form>
          <p className="mt-4 text-center text-sm text-muted-foreground">
            Забыли пароль? Попросите руководителя дать новую ссылку.
          </p>
          <p className="mt-2 text-center text-sm text-muted-foreground">
            Нет аккаунта?{" "}
            <Link className="font-medium text-primary hover:underline" href="/register">
              Зарегистрироваться
            </Link>
          </p>
        </CardContent>
      </Card>
    </main>
  );
}

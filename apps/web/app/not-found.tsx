import Link from 'next/link';

export default function NotFound() {
  return (
    <div className="flex min-h-screen flex-col items-center justify-center gap-3 p-6 text-center">
      <p className="text-5xl font-semibold text-primary">404</p>
      <p className="text-lg font-medium">Página não encontrada</p>
      <Link href="/dashboard" className="text-sm text-primary hover:underline">
        Voltar ao painel
      </Link>
    </div>
  );
}

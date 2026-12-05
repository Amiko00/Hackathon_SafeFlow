import { useEffect, useState } from 'react';
import { createRoot } from 'react-dom/client';
import './style.css';

function App() {
  const [status, setStatus] = useState('კავშირი მოწმდება…');
  useEffect(() => {
    async function checkHealth() {
      const response = await fetch('/api/health');
      if (!response.ok) throw new Error();
      const health = await response.json();
      if (health.ok !== true || !['sim', 'tbc'].includes(health.paymentMode)) throw new Error();
      setStatus(health.paymentMode === 'sim' ? 'გადახდის რეჟიმი: სიმულაცია' : 'გადახდის რეჟიმი: TBC');
    }
    checkHealth().catch(() => setStatus('სერვერთან კავშირი ვერ დამყარდა.'));
  }, []);
  return <main><h1>იპოვე</h1><p role="status">{status}</p></main>;
}

createRoot(document.getElementById('root')!).render(<App />);

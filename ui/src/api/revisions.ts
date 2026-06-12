import { Revisions } from '@/types/revisions';

const API_BASE = process.env.EXPO_PUBLIC_API_URL ?? 'http://baby.local';

export const fetchRevisions = async (): Promise<Revisions> => {
  const response = await fetch(`${API_BASE}/revisions`);
  if (!response.ok) {
    throw new Error('Failed to fetch revisions');
  }
  return response.json();
};

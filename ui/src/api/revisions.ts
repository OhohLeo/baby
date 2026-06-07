import { Revisions } from '../types/revisions';

export const fetchRevisions = async (): Promise<Revisions> => {
  const response = await fetch('http://baby.local/revisions');
  if (!response.ok) {
    throw new Error('Failed to fetch revisions');
  }
  return response.json();
};

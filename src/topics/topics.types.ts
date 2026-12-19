export interface GeneratedQuery {
  text: string;
  normalizedQuery: string;
}

export interface TopicPlan {
  matchCriteria: {
    description: string;
    required: string[];
    significance: string[];
    exclude: string[];
  };
  queries: GeneratedQuery[];
}

export interface TopicResponse {
  id: string;
  text: string;
  minArticleScore: number;
  notificationsEnabled: boolean;
  generationStatus: 'pending' | 'processing' | 'ready' | 'failed';
  createdAt: string;
}

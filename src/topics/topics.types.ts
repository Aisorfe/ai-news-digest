export interface GeneratedQuery {
  text: string;
  normalizedQuery: string;
  priority: 'core' | 'supplemental';
}

export interface TopicPlan {
  matchCriteria: {
    description: string;
    required: string[];
    exclude: string[];
  };
  queries: GeneratedQuery[];
}

export interface TopicResponse {
  id: string;
  text: string;
  createdAt: string;
}

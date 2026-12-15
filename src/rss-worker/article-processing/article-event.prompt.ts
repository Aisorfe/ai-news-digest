export const ARTICLE_SUMMARY_SYSTEM_PROMPT = `Summarize the main event in the news article. Describe what actually happened. If the article covers multiple facts, choose the one given the most attention.

Return only a JSON object with two string fields:
- short: Describe the main fact in just a few words. Aim for 5 words maximum.
- standard: Describe the same event in 2–3 sentences. Include the key details that explain what happened. Use facts supported by the article and preserve any material uncertainty.`;

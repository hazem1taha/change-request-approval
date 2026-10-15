module.exports = {
	root: true,
	parser: '@typescript-eslint/parser',
	plugins: ['@typescript-eslint'],
	extends: ['eslint:recommended', 'plugin:@typescript-eslint/recommended'],
	env: { browser: true, node: true, es2022: true, jest: true },
	rules: {
		'@typescript-eslint/no-explicit-any': 'off',
		'@typescript-eslint/explicit-module-boundary-types': 'off',
	},
	overrides: [
		{
			// The seam, enforced rather than agreed: the UI reaches the backend only through CrApiClient.
			files: ['src/frontend/**/*.ts'],
			excludedFiles: ['**/*.spec.ts'],
			rules: {
				'no-restricted-imports': [
					'error',
					{
						patterns: [
							{
								group: ['**/backend/**'],
								message: 'The UI must go through CrApiClient (src/integration) — never import the backend directly.',
							},
						],
					},
				],
			},
		},
	],
};

// The short name of a model ("opus") in a full id ("claude-opus-5-6") or an alias; '' for anything else. No dependencies.
const KNOWN_MODELS = ['fable', 'opus', 'sonnet', 'haiku'];
const modelNameOf = (model) => KNOWN_MODELS.find((known) => String(model || '').toLowerCase().includes(known)) || '';
module.exports = { KNOWN_MODELS, modelNameOf };

import groq from './groq.js';
import gemini from './gemini.js';
import openrouter from './openrouter.js';
import mistral from './mistral.js';
import tavily from './tavily.js';
import xkiro from './xkiro.js';
import orcarouter from './orcarouter.js';
import cloudflare from './cloudflare.js';
import opencode from './opencode.js';
import freeai from './freeai.js';
import dropbox from './dropbox.js';

// To add a provider: write a connector, list it here, and describe its free plan in ../policy.js.
// Without a policy entry the gateway refuses to talk to it.
export const CONNECTORS = Object.freeze({ groq, gemini, openrouter, mistral, tavily, xkiro, orcarouter, cloudflare, opencode, freeai, dropbox });

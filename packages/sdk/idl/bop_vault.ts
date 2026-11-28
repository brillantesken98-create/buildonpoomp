/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/bop_vault.json`.
 */
export type BopVault = {
  "address": "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW",
  "metadata": {
    "name": "bopVault",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "buildonpump.fun creator-fee vault: enforces a coin's fee split on top of pump.fun"
  },
  "instructions": [
    {
      "name": "acceptAdmin",
      "docs": [
        "Second step of an admin transfer: the proposed key proves it exists",
        "and can sign."
      ],
      "discriminator": [
        112,
        42,
        45,
        90,
        116,
        181,
        13,
        170
      ],
      "accounts": [
        {
          "name": "pendingAdmin",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "activate",
      "docs": [
        "Permissionless. Binds the vault to the coin pump.fun actually created:",
        "the bonding curve must exist, its creator must be this vault's inbox,",
        "and the coin must be a type the vault can serve (SOL-paired, Token-2022,",
        "not mayhem, not cashback, not a pump.fun holder-reward coin). Nothing",
        "is booked, bought or paid for a vault that is not active; interfaces",
        "should list active vaults only. `collect`, `buyback_and_burn` and",
        "`dev_buy` run the same check themselves on first use."
      ],
      "discriminator": [
        194,
        203,
        35,
        100,
        151,
        55,
        170,
        82
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        }
      ],
      "args": []
    },
    {
      "name": "applyRewardsAuthority",
      "docs": [
        "Permissionless once the time lock has elapsed: the proposed rewards",
        "authority replaces the current one."
      ],
      "discriminator": [
        142,
        210,
        94,
        47,
        250,
        158,
        59,
        62
      ],
      "accounts": [
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "buybackAndBurn",
      "docs": [
        "Permissionless crank: buys the coin on its pump.fun bonding curve with",
        "lamports from the buyback bucket (the inbox PDA is the buyer) and burns",
        "what was bought.",
        "",
        "Limits a hostile cranker cannot get around:",
        "- `spend_lamports` <= bucket, <= the vault's per-call maximum,",
        "<= the impact cap (a share of the curve's virtual quote reserves",
        "derived from pump.fun's current non-LP fee, see constants.rs) and",
        "below what would complete the curve (the vault never performs the",
        "curve-completing buy, whose second leg trades at the future pool's",
        "price);",
        "- `spend_lamports` >= MIN_BUYBACK_FILL_BPS of the smallest of those",
        "limits, so the interval cannot be consumed by a dust buy;",
        "- at least `buyback_min_interval_secs` since the previous buyback;",
        "- `min_tokens_out` >= the constant-product quote for that spend, net",
        "of pump.fun's current trade fee, minus `buyback_max_slippage_bps`.",
        "",
        "The bucket is debited by exactly what the trade cost, never by more",
        "than `spend_lamports`: rent pump.fun charges the buyer on top (first",
        "trade, layout upgrades) is paid by the cranker out of a cushion it",
        "lends for the duration of the instruction."
      ],
      "discriminator": [
        121,
        156,
        154,
        165,
        194,
        86,
        180,
        130
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Pays for the inbox token account if it does not exist yet."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint",
          "writable": true
        },
        {
          "name": "inboxTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "inbox"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "pumpGlobal"
        },
        {
          "name": "quoteMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "bondingCurve",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "associatedBaseBondingCurve",
          "writable": true
        },
        {
          "name": "associatedQuoteBondingCurve",
          "writable": true
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "userVolumeAccumulator",
          "writable": true
        },
        {
          "name": "pumpFeeConfig"
        },
        {
          "name": "pumpFeeProgram",
          "address": "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ"
        },
        {
          "name": "buybackFeeRecipient",
          "writable": true
        },
        {
          "name": "pumpEventAuthority"
        },
        {
          "name": "pumpProgram",
          "address": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "quoteTokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "spendLamports",
          "type": "u64"
        },
        {
          "name": "minTokensOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "buybackAndBurnAmm",
      "docs": [
        "The buyback for a graduated coin: same crank, same limits, but the buy",
        "happens on the coin's canonical PumpSwap pool. The inbox wraps the",
        "spend into its wrapped-SOL account, buys with `buy_exact_quote_in_v2`,",
        "burns the tokens and closes the wrapped-SOL account back into itself.",
        "The impact cap is taken on the pool's effective quote reserves."
      ],
      "discriminator": [
        31,
        183,
        165,
        111,
        14,
        222,
        108,
        76
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Pays for the inbox token account if it does not exist yet."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint",
          "writable": true
        },
        {
          "name": "inboxTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "inbox"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "inboxQuoteAccount",
          "docs": [
            "closed inside the instruction."
          ],
          "writable": true
        },
        {
          "name": "quoteMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "pool",
          "writable": true
        },
        {
          "name": "poolBaseTokenAccount",
          "writable": true
        },
        {
          "name": "poolQuoteTokenAccount",
          "writable": true
        },
        {
          "name": "ammGlobalConfig"
        },
        {
          "name": "userVolumeAccumulator",
          "writable": true
        },
        {
          "name": "ammFeeConfig"
        },
        {
          "name": "pumpFeeProgram",
          "address": "pfeeUxB6jkeY1Hxd7CsFCAjcbHA9rWtchMGdZ6VojVZ"
        },
        {
          "name": "buybackFeeRecipient",
          "writable": true
        },
        {
          "name": "ammEventAuthority"
        },
        {
          "name": "ammProgram",
          "address": "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "quoteTokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "spendLamports",
          "type": "u64"
        },
        {
          "name": "minTokensOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "cancelDevBuy",
      "docs": [
        "Vault authority only: take the dev-buy deposit back instead of buying.",
        "After this no dev buy is possible for the vault."
      ],
      "discriminator": [
        201,
        120,
        93,
        68,
        241,
        122,
        75,
        221
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "cancelRewardsEpoch",
      "docs": [
        "Guardian only: cancels a rewards epoch (normally during its challenge",
        "delay, before any claim is possible). Everything not yet claimed goes",
        "back to the holder bucket and the epoch account is closed."
      ],
      "discriminator": [
        74,
        148,
        115,
        191,
        209,
        57,
        157,
        103
      ],
      "accounts": [
        {
          "name": "guardian",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "epoch"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "claimReward",
      "docs": [
        "Permissionless: anyone may submit a holder's proof, the lamports always",
        "go to the holder named in the leaf."
      ],
      "discriminator": [
        149,
        95,
        181,
        242,
        94,
        90,
        158,
        162
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "holder",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "index",
          "type": "u32"
        },
        {
          "name": "amount",
          "type": "u64"
        },
        {
          "name": "proof",
          "type": {
            "vec": {
              "array": [
                "u8",
                32
              ]
            }
          }
        }
      ]
    },
    {
      "name": "closeUnboundVault",
      "docs": [
        "Vault authority only, and only for a vault that is not active and",
        "CANNOT be activated (the coin was never created, or was created with",
        "another creator or as an unsupported type). Returns everything on the",
        "inbox (rent reserve, dev-buy deposit) and the vault account's rent."
      ],
      "discriminator": [
        244,
        202,
        133,
        71,
        78,
        20,
        107,
        98
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "bondingCurve",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "collect",
      "docs": [
        "Permissionless. Invokes pump.fun's `sweep_creator_fee` and",
        "`collect_creator_fee_v2` for the inbox, then books everything new on",
        "the inbox into the buckets. After graduation the creator fees accrue",
        "on the PumpSwap pool instead: use `collect_amm` (this instruction then",
        "only picks up what was left on the curve and says so in its event)."
      ],
      "discriminator": [
        208,
        47,
        194,
        155,
        17,
        98,
        82,
        236
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Pays pump.fun's small rent top-ups, if any."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "pumpGlobal"
        },
        {
          "name": "quoteMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "quoteTokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        },
        {
          "name": "bondingCurve",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "associatedQuoteBondingCurve",
          "writable": true
        },
        {
          "name": "creatorVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  114,
                  101,
                  97,
                  116,
                  111,
                  114,
                  45,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "inbox"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "creatorVaultQuoteAccount",
          "writable": true
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "pumpEventAuthority"
        },
        {
          "name": "pumpProgram",
          "address": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
        }
      ],
      "args": []
    },
    {
      "name": "collectAmm",
      "docs": [
        "Permissionless, for a graduated coin: pulls the creator fees out of the",
        "coin's canonical PumpSwap pool (`sweep_creator_fee`), moves them to",
        "pump.fun's creator vault (`transfer_creator_fees_to_pump_v2`), collects",
        "that vault into the inbox (`collect_creator_fee_v2`) and books the",
        "result. One instruction, so a cranker cannot run half the route."
      ],
      "discriminator": [
        108,
        26,
        9,
        54,
        84,
        211,
        61,
        64
      ],
      "accounts": [
        {
          "name": "cranker",
          "docs": [
            "Pays PumpSwap's / pump.fun's small rent top-ups, if any."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "quoteMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "pool",
          "writable": true
        },
        {
          "name": "poolQuoteTokenAccount",
          "writable": true
        },
        {
          "name": "ammGlobalConfig"
        },
        {
          "name": "coinCreatorVaultAuthority",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  114,
                  101,
                  97,
                  116,
                  111,
                  114,
                  95,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "inbox"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                12,
                20,
                222,
                252,
                130,
                94,
                198,
                118,
                148,
                37,
                8,
                24,
                187,
                101,
                64,
                101,
                244,
                41,
                141,
                49,
                86,
                213,
                113,
                180,
                212,
                248,
                9,
                12,
                24,
                233,
                168,
                99
              ]
            }
          }
        },
        {
          "name": "coinCreatorVaultAta",
          "writable": true
        },
        {
          "name": "creatorVault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  114,
                  101,
                  97,
                  116,
                  111,
                  114,
                  45,
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "inbox"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "creatorVaultQuoteAccount",
          "writable": true
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "ammEventAuthority"
        },
        {
          "name": "ammProgram",
          "address": "pAMMBay6oceH9fJKBRHGP5D4bD4sWpmSwMn52FMfXEA"
        },
        {
          "name": "pumpEventAuthority"
        },
        {
          "name": "pumpProgram",
          "address": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
        },
        {
          "name": "quoteTokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "devBuy",
      "docs": [
        "Vault authority only, once. Spends the deposit taken at init_vault on",
        "the curve with the inbox PDA as buyer (the coin's tax-exempt creator)",
        "and moves the tokens into the dev-lock account. The lock clock starts",
        "now. Put it in the launch transaction right after pump's create_v2."
      ],
      "discriminator": [
        204,
        237,
        9,
        67,
        164,
        234,
        146,
        78
      ],
      "accounts": [
        {
          "name": "authority",
          "writable": true,
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "inboxTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "account",
                "path": "inbox"
              },
              {
                "kind": "account",
                "path": "tokenProgram"
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                140,
                151,
                37,
                143,
                78,
                36,
                137,
                241,
                187,
                61,
                16,
                41,
                20,
                142,
                13,
                131,
                11,
                90,
                19,
                153,
                218,
                255,
                16,
                132,
                4,
                142,
                123,
                216,
                219,
                233,
                248,
                89
              ]
            }
          }
        },
        {
          "name": "devLockTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  108,
                  111,
                  99,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "pumpGlobal"
        },
        {
          "name": "quoteMint",
          "address": "So11111111111111111111111111111111111111112"
        },
        {
          "name": "bondingCurve",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  98,
                  111,
                  110,
                  100,
                  105,
                  110,
                  103,
                  45,
                  99,
                  117,
                  114,
                  118,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ],
            "program": {
              "kind": "const",
              "value": [
                1,
                86,
                224,
                246,
                147,
                102,
                90,
                207,
                68,
                219,
                21,
                104,
                191,
                23,
                91,
                170,
                81,
                137,
                203,
                151,
                245,
                210,
                255,
                59,
                101,
                93,
                43,
                182,
                253,
                109,
                24,
                176
              ]
            }
          }
        },
        {
          "name": "associatedBaseBondingCurve",
          "writable": true
        },
        {
          "name": "associatedQuoteBondingCurve",
          "writable": true
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "userVolumeAccumulator",
          "writable": true
        },
        {
          "name": "pumpFeeConfig"
        },
        {
          "name": "buybackFeeRecipient",
          "writable": true
        },
        {
          "name": "pumpEventAuthority"
        },
        {
          "name": "pumpProgram",
          "address": "6EF8rrecthR5Dkzon8Nwu78hRvfCKubJ14M5uBEwF6P"
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        },
        {
          "name": "quoteTokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "associatedTokenProgram",
          "address": "ATokenGPvbdGVxr1b2hvZbsiqW5xWH25efTNsLJA8knL"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "minTokensOut",
          "type": "u64"
        }
      ]
    },
    {
      "name": "expireRewardsEpoch",
      "docs": [
        "Permissionless, after the epoch's expiry: unclaimed lamports go back to",
        "the holder bucket and the epoch account's rent returns to its payer."
      ],
      "discriminator": [
        198,
        208,
        107,
        73,
        10,
        194,
        76,
        147
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          },
          "relations": [
            "epoch"
          ]
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "epoch.epoch_id",
                "account": "rewardEpoch"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true,
          "relations": [
            "epoch"
          ]
        }
      ],
      "args": []
    },
    {
      "name": "initVault",
      "docs": [
        "Creates the vault for a mint. The mint keypair must sign: only whoever",
        "is launching the coin can choose its rules, and nobody can squat a",
        "vault for somebody else's mint. Pre-funds the inbox with its rent",
        "reserve (pump.fun's collect silently pays nothing into an account that",
        "would stay below rent exemption) and takes the dev-buy deposit."
      ],
      "discriminator": [
        77,
        79,
        85,
        150,
        33,
        217,
        52,
        106
      ],
      "accounts": [
        {
          "name": "launcher",
          "writable": true,
          "signer": true
        },
        {
          "name": "mint",
          "docs": [
            "The coin's mint keypair. It signs pump's create_v2 in the same launch,",
            "so requiring it here ties the vault to whoever launches the coin."
          ],
          "signer": true
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "mint"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "initVaultArgs"
            }
          }
        }
      ]
    },
    {
      "name": "initializePlatform",
      "docs": [
        "One-time setup. Only the program's upgrade authority may call it, so",
        "nobody can front-run the deployer."
      ],
      "discriminator": [
        119,
        201,
        101,
        45,
        75,
        122,
        89,
        3
      ],
      "accounts": [
        {
          "name": "upgradeAuthority",
          "writable": true,
          "signer": true
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "program",
          "address": "2DagvGhkcLxciVms44wXqpRLd923LuW3XGiR1PGHpnhW"
        },
        {
          "name": "programData"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "initializePlatformArgs"
            }
          }
        }
      ]
    },
    {
      "name": "payCreator",
      "docs": [
        "Permissionless: pays the whole creator bucket to the stored wallet."
      ],
      "discriminator": [
        243,
        54,
        64,
        68,
        128,
        10,
        179,
        221
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "creatorWallet",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "payPlatform",
      "docs": [
        "Permissionless: pays the whole platform bucket to the treasury."
      ],
      "discriminator": [
        58,
        135,
        149,
        193,
        199,
        230,
        249,
        77
      ],
      "accounts": [
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "treasury",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": []
    },
    {
      "name": "postRewardsEpoch",
      "docs": [
        "Rewards authority only. Reserves `total_lamports` of the holder bucket",
        "for a merkle tree of (index, holder, lamports) leaves. TRUST: the",
        "program cannot verify the tree against token balances; it only",
        "guarantees the epoch can never pay out more than `total_lamports`,",
        "never pays a leaf twice and returns what is unclaimed at expiry."
      ],
      "discriminator": [
        162,
        4,
        127,
        82,
        81,
        251,
        121,
        245
      ],
      "accounts": [
        {
          "name": "rewardsAuthority",
          "writable": true,
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "epoch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  112,
                  111,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "vault"
              },
              {
                "kind": "account",
                "path": "vault.next_epoch",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "merkleRoot",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        },
        {
          "name": "totalLamports",
          "type": "u64"
        },
        {
          "name": "numLeaves",
          "type": "u32"
        },
        {
          "name": "claimWindowSecs",
          "type": "i64"
        }
      ]
    },
    {
      "name": "raiseBuybackSlippage",
      "docs": [
        "Vault authority only, allowed on a locked vault too: RAISES the",
        "buyback slippage tolerance (never lowers it, never above the hard cap).",
        "This is the one knob that must stay movable, so that a pump.fun change",
        "can never leave a locked buyback bucket unspendable."
      ],
      "discriminator": [
        151,
        50,
        212,
        166,
        32,
        92,
        116,
        19
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "newSlippageBps",
          "type": "u16"
        }
      ]
    },
    {
      "name": "releaseDevTokens",
      "docs": [
        "Permissionless. Sends the vested, not yet released dev tokens to a",
        "token account owned by the stored creator wallet."
      ],
      "discriminator": [
        55,
        184,
        218,
        165,
        190,
        45,
        85,
        42
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "mint"
        },
        {
          "name": "devLockTokenAccount",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  100,
                  101,
                  118,
                  95,
                  108,
                  111,
                  99,
                  107
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "creatorTokenAccount",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenzQdBNbLqP5VEhdkAS6EPFLC1PHnBqCXEpPxuEb"
        }
      ],
      "args": []
    },
    {
      "name": "setGuardian",
      "docs": [
        "Guardian only: hands the guardian role to another key. The new key",
        "must co-sign, so the role cannot be sent to an address nobody controls."
      ],
      "discriminator": [
        147,
        243,
        50,
        121,
        154,
        164,
        50,
        30
      ],
      "accounts": [
        {
          "name": "guardian",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "newGuardian",
          "signer": true
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "sync",
      "docs": [
        "Permissionless. Books lamports that are already on the inbox (someone",
        "ran pump.fun's collect directly, or sent SOL) without touching pump.fun."
      ],
      "discriminator": [
        4,
        219,
        40,
        164,
        21,
        157,
        189,
        88
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "unwrapQuote",
      "docs": [
        "Permissionless. Closes a wrapped-SOL token account owned by the inbox",
        "into the inbox and books the lamports like any other income. Needed",
        "when someone collects PumpSwap creator fees with",
        "`collect_coin_creator_fee`, which pays wrapped SOL."
      ],
      "discriminator": [
        228,
        164,
        235,
        228,
        105,
        188,
        144,
        168
      ],
      "accounts": [
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inbox",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  105,
                  110,
                  98,
                  111,
                  120
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        },
        {
          "name": "inboxQuoteAccount",
          "writable": true
        },
        {
          "name": "quoteTokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "updatePlatform",
      "docs": [
        "Admin-only. The fee can move only within the hard cap and only affects",
        "vaults created afterwards. A new admin is only PROPOSED here (see",
        "accept_admin) and so is a new rewards authority (see",
        "apply_rewards_authority, time-locked). The guardian cannot be changed",
        "by the admin at all."
      ],
      "discriminator": [
        46,
        78,
        138,
        189,
        47,
        163,
        120,
        85
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "updatePlatformArgs"
            }
          }
        }
      ]
    },
    {
      "name": "updateRules",
      "docs": [
        "Vault authority only, and only while the vault is not locked. Passing",
        "`lock = true` makes this the last change ever. The platform fee and the",
        "dev lock schedule are not part of the rules and can never change."
      ],
      "discriminator": [
        9,
        156,
        238,
        50,
        25,
        101,
        141,
        28
      ],
      "accounts": [
        {
          "name": "authority",
          "signer": true,
          "relations": [
            "vault"
          ]
        },
        {
          "name": "vault",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  97,
                  117,
                  108,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "vault.mint",
                "account": "vault"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "args",
          "type": {
            "defined": {
              "name": "rulesArgs"
            }
          }
        }
      ]
    },
    {
      "name": "vetoRewardsAuthority",
      "docs": [
        "Guardian only: drops a pending rewards-authority change."
      ],
      "discriminator": [
        239,
        66,
        172,
        105,
        34,
        32,
        229,
        186
      ],
      "accounts": [
        {
          "name": "guardian",
          "signer": true,
          "relations": [
            "platform"
          ]
        },
        {
          "name": "platform",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  108,
                  97,
                  116,
                  102,
                  111,
                  114,
                  109
                ]
              }
            ]
          }
        }
      ],
      "args": []
    }
  ],
  "accounts": [
    {
      "name": "platform",
      "discriminator": [
        77,
        92,
        204,
        58,
        187,
        98,
        91,
        12
      ]
    },
    {
      "name": "rewardEpoch",
      "discriminator": [
        214,
        103,
        106,
        97,
        14,
        4,
        33,
        156
      ]
    },
    {
      "name": "vault",
      "discriminator": [
        211,
        8,
        232,
        43,
        2,
        152,
        117,
        119
      ]
    }
  ],
  "events": [
    {
      "name": "buybackBurned",
      "discriminator": [
        186,
        84,
        241,
        202,
        152,
        185,
        0,
        115
      ]
    },
    {
      "name": "creatorPaid",
      "discriminator": [
        110,
        132,
        111,
        208,
        170,
        45,
        93,
        98
      ]
    },
    {
      "name": "devBuyCancelled",
      "discriminator": [
        67,
        17,
        138,
        90,
        120,
        184,
        91,
        242
      ]
    },
    {
      "name": "devBuyExecuted",
      "discriminator": [
        33,
        80,
        119,
        197,
        122,
        243,
        233,
        194
      ]
    },
    {
      "name": "devTokensReleased",
      "discriminator": [
        183,
        134,
        153,
        229,
        86,
        9,
        85,
        149
      ]
    },
    {
      "name": "feesCollected",
      "discriminator": [
        233,
        23,
        117,
        225,
        107,
        178,
        254,
        8
      ]
    },
    {
      "name": "platformInitialized",
      "discriminator": [
        16,
        222,
        212,
        5,
        213,
        140,
        112,
        162
      ]
    },
    {
      "name": "platformPaid",
      "discriminator": [
        184,
        170,
        218,
        39,
        0,
        238,
        11,
        78
      ]
    },
    {
      "name": "platformUpdated",
      "discriminator": [
        75,
        10,
        83,
        45,
        92,
        4,
        133,
        128
      ]
    },
    {
      "name": "rewardClaimed",
      "discriminator": [
        49,
        28,
        87,
        84,
        158,
        48,
        229,
        175
      ]
    },
    {
      "name": "rewardsEpochCancelled",
      "discriminator": [
        28,
        249,
        219,
        138,
        120,
        136,
        205,
        250
      ]
    },
    {
      "name": "rewardsEpochExpired",
      "discriminator": [
        109,
        232,
        156,
        194,
        78,
        100,
        75,
        253
      ]
    },
    {
      "name": "rewardsEpochPosted",
      "discriminator": [
        120,
        60,
        21,
        61,
        196,
        148,
        10,
        118
      ]
    },
    {
      "name": "rulesUpdated",
      "discriminator": [
        100,
        24,
        7,
        239,
        176,
        206,
        193,
        94
      ]
    },
    {
      "name": "vaultActivated",
      "discriminator": [
        76,
        220,
        220,
        110,
        216,
        252,
        88,
        84
      ]
    },
    {
      "name": "vaultClosed",
      "discriminator": [
        238,
        129,
        38,
        228,
        227,
        118,
        249,
        215
      ]
    },
    {
      "name": "vaultInitialized",
      "discriminator": [
        180,
        43,
        207,
        2,
        18,
        71,
        3,
        75
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "platformFeeTooHigh",
      "msg": "Platform fee is above the hard-coded maximum"
    },
    {
      "code": 6001,
      "name": "notPlatformAdmin",
      "msg": "Signer is not the platform admin"
    },
    {
      "code": 6002,
      "name": "notUpgradeAuthority",
      "msg": "Signer is not the program upgrade authority"
    },
    {
      "code": 6003,
      "name": "notRewardsAuthority",
      "msg": "Signer is not the platform rewards authority"
    },
    {
      "code": 6004,
      "name": "notVaultAuthority",
      "msg": "Signer is not the vault authority"
    },
    {
      "code": 6005,
      "name": "invalidSplit",
      "msg": "Split must sum to exactly 10000 bps"
    },
    {
      "code": 6006,
      "name": "invalidAddress",
      "msg": "Address must not be the default public key"
    },
    {
      "code": 6007,
      "name": "rulesLocked",
      "msg": "Vault rules are locked forever"
    },
    {
      "code": 6008,
      "name": "invalidBuybackParams",
      "msg": "Buyback parameters are outside the allowed range"
    },
    {
      "code": 6009,
      "name": "invalidDevLockParams",
      "msg": "Dev lock cliff or duration is outside the allowed range"
    },
    {
      "code": 6010,
      "name": "mathOverflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6011,
      "name": "inboxUnderfunded",
      "msg": "Inbox holds fewer lamports than the vault has accounted for"
    },
    {
      "code": 6012,
      "name": "nothingToPay",
      "msg": "Nothing to pay out"
    },
    {
      "code": 6013,
      "name": "wrongRecipient",
      "msg": "Recipient does not match the wallet stored on chain"
    },
    {
      "code": 6014,
      "name": "wrongMint",
      "msg": "Account does not belong to this vault's mint"
    },
    {
      "code": 6015,
      "name": "invalidBondingCurve",
      "msg": "Bonding curve account is invalid"
    },
    {
      "code": 6016,
      "name": "invalidPool",
      "msg": "PumpSwap pool account is invalid or not the coin's canonical pool"
    },
    {
      "code": 6017,
      "name": "curveComplete",
      "msg": "Bonding curve is complete: buyback on the curve is no longer possible"
    },
    {
      "code": 6018,
      "name": "unsupportedQuoteMint",
      "msg": "Only SOL-paired coins are supported"
    },
    {
      "code": 6019,
      "name": "zeroSpend",
      "msg": "Spend must be greater than zero"
    },
    {
      "code": 6020,
      "name": "spendAboveMax",
      "msg": "Spend is above the vault's per-call maximum"
    },
    {
      "code": 6021,
      "name": "spendAboveBucket",
      "msg": "Spend is above the buyback bucket"
    },
    {
      "code": 6022,
      "name": "spendAboveImpactCap",
      "msg": "Spend is too large relative to the curve's reserves"
    },
    {
      "code": 6023,
      "name": "buybackTooSoon",
      "msg": "Buyback called before the minimum interval elapsed"
    },
    {
      "code": 6024,
      "name": "slippageTooLoose",
      "msg": "min_tokens_out is below the on-chain slippage floor"
    },
    {
      "code": 6025,
      "name": "slippageExceeded",
      "msg": "Fewer tokens were received than min_tokens_out"
    },
    {
      "code": 6026,
      "name": "bucketExceeded",
      "msg": "Buy cost more lamports than the bucket holds"
    },
    {
      "code": 6027,
      "name": "devBuyAlreadyDone",
      "msg": "Dev buy was already executed or cancelled"
    },
    {
      "code": 6028,
      "name": "noDevBuyPending",
      "msg": "No dev buy was funded for this vault"
    },
    {
      "code": 6029,
      "name": "nothingVested",
      "msg": "No dev tokens are releasable yet"
    },
    {
      "code": 6030,
      "name": "invalidEpochParams",
      "msg": "Rewards epoch parameters are invalid"
    },
    {
      "code": 6031,
      "name": "epochAboveBucket",
      "msg": "Epoch total is above the holder rewards bucket"
    },
    {
      "code": 6032,
      "name": "claimWindowTooShort",
      "msg": "Claim window is shorter than the platform minimum"
    },
    {
      "code": 6033,
      "name": "epochExpired",
      "msg": "Rewards epoch has expired"
    },
    {
      "code": 6034,
      "name": "epochNotExpired",
      "msg": "Rewards epoch has not expired yet"
    },
    {
      "code": 6035,
      "name": "alreadyClaimed",
      "msg": "Reward was already claimed"
    },
    {
      "code": 6036,
      "name": "invalidProof",
      "msg": "Merkle proof is invalid"
    },
    {
      "code": 6037,
      "name": "invalidLeafIndex",
      "msg": "Leaf index is out of range"
    },
    {
      "code": 6038,
      "name": "epochOverdrawn",
      "msg": "Claims would exceed the epoch total"
    },
    {
      "code": 6039,
      "name": "platformFeeAboveExpected",
      "msg": "Platform fee in force is above the maximum the launcher accepted"
    },
    {
      "code": 6040,
      "name": "vaultNotActive",
      "msg": "Vault is not active: the coin has not been verified on pump.fun yet"
    },
    {
      "code": 6041,
      "name": "creatorNotInbox",
      "msg": "The coin's pump.fun creator is not this vault's inbox"
    },
    {
      "code": 6042,
      "name": "unsupportedCoinType",
      "msg": "Coin type is not supported (mayhem, cashback, holder-reward or not Token-2022)"
    },
    {
      "code": 6043,
      "name": "vaultAlreadyActive",
      "msg": "Vault is already active"
    },
    {
      "code": 6044,
      "name": "vaultBindable",
      "msg": "The coin passes the binding check: activate the vault instead of closing it"
    },
    {
      "code": 6045,
      "name": "bucketBelowMinimum",
      "msg": "Buyback bucket is below the minimum spend"
    },
    {
      "code": 6046,
      "name": "spendBelowMinimum",
      "msg": "Spend is below the minimum share of what the limits allow"
    },
    {
      "code": 6047,
      "name": "buybackUnavailable",
      "msg": "The venue allows less than the minimum spend right now"
    },
    {
      "code": 6048,
      "name": "spendWouldCompleteCurve",
      "msg": "Spend would complete the bonding curve"
    },
    {
      "code": 6049,
      "name": "rentAboveCushion",
      "msg": "pump.fun charged more rent than the cushion covers"
    },
    {
      "code": 6050,
      "name": "invalidFeeData",
      "msg": "pump.fun fee program returned no usable fee data"
    },
    {
      "code": 6051,
      "name": "slippageNotRaised",
      "msg": "Slippage tolerance can only be raised"
    },
    {
      "code": 6052,
      "name": "notPendingAdmin",
      "msg": "Signer is not the pending admin"
    },
    {
      "code": 6053,
      "name": "notGuardian",
      "msg": "Signer is not the platform guardian"
    },
    {
      "code": 6054,
      "name": "noPendingRewardsAuthority",
      "msg": "No rewards authority change is pending"
    },
    {
      "code": 6055,
      "name": "timelockNotElapsed",
      "msg": "Rewards authority time lock has not elapsed"
    },
    {
      "code": 6056,
      "name": "epochAboveCap",
      "msg": "Epoch total is above the per-epoch share of the holder bucket"
    },
    {
      "code": 6057,
      "name": "epochTooSoon",
      "msg": "Previous rewards epoch of this vault was posted too recently"
    },
    {
      "code": 6058,
      "name": "claimNotOpen",
      "msg": "Claims for this epoch have not opened yet"
    },
    {
      "code": 6059,
      "name": "leafBelowMinimum",
      "msg": "Leaf is below the epoch's minimum payable amount"
    }
  ],
  "types": [
    {
      "name": "buybackBurned",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "lamportsSpent",
            "type": "u64"
          },
          {
            "name": "tokensBought",
            "type": "u64"
          },
          {
            "name": "tokensBurned",
            "type": "u64"
          },
          {
            "name": "minTokensOut",
            "type": "u64"
          },
          {
            "name": "buybackLamportsLeft",
            "type": "u64"
          },
          {
            "name": "rentPaidByCranker",
            "docs": [
              "Rent pump.fun charged on top of the spend; paid by the cranker."
            ],
            "type": "u64"
          },
          {
            "name": "onAmm",
            "docs": [
              "false = pump.fun bonding curve, true = PumpSwap pool."
            ],
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "creatorPaid",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "devBuyCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "refundedLamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "devBuyExecuted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "lamportsSpent",
            "type": "u64"
          },
          {
            "name": "tokensLocked",
            "type": "u64"
          },
          {
            "name": "lockStartTs",
            "type": "i64"
          },
          {
            "name": "cliffSecs",
            "type": "i64"
          },
          {
            "name": "vestingSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "devTokensReleased",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "totalReleased",
            "type": "u64"
          },
          {
            "name": "totalLocked",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "feesCollected",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "docs": [
              "Lamports newly allocated by this call."
            ],
            "type": "u64"
          },
          {
            "name": "toPlatform",
            "type": "u64"
          },
          {
            "name": "toBuyback",
            "type": "u64"
          },
          {
            "name": "toHolders",
            "type": "u64"
          },
          {
            "name": "toCreator",
            "type": "u64"
          },
          {
            "name": "dust",
            "docs": [
              "Rounding remainder left unallocated; it is included in the next call."
            ],
            "type": "u64"
          },
          {
            "name": "viaPumpCpi",
            "docs": [
              "True when pump.fun's sweep + collect were invoked by this call."
            ],
            "type": "bool"
          },
          {
            "name": "viaAmmCpi",
            "docs": [
              "True when this call also pulled the PumpSwap pool's creator fees",
              "(collect_amm)."
            ],
            "type": "bool"
          },
          {
            "name": "curveComplete",
            "docs": [
              "`collect` only: the bonding curve is complete, so new creator fees now",
              "accrue on the PumpSwap pool and need `collect_amm`."
            ],
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "initVaultArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "rules",
            "type": {
              "defined": {
                "name": "rulesArgs"
              }
            }
          },
          {
            "name": "maxPlatformFeeBps",
            "docs": [
              "The highest platform fee the launcher accepts. init_vault fails if the",
              "fee in force is above it, so an admin change between quote and send",
              "cannot be locked into the vault."
            ],
            "type": "u16"
          },
          {
            "name": "devBuyLamports",
            "docs": [
              "Lamports the launcher deposits for the locked dev buy (0 = none)."
            ],
            "type": "u64"
          },
          {
            "name": "devCliffSecs",
            "type": "i64"
          },
          {
            "name": "devVestingSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "initializePlatformArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "docs": [
              "Independent veto key for rewards epochs; must differ from the admin",
              "and from the rewards authority."
            ],
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "minClaimWindowSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "platform",
      "docs": [
        "Singleton platform configuration. PDA: [\"platform\"]."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "docs": [
              "Receives the platform fee bucket of every vault (pay_platform)."
            ],
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthority",
            "docs": [
              "The only key allowed to post holder-reward merkle roots. TRUSTED: the",
              "program cannot check that a root matches real token holdings."
            ],
            "type": "pubkey"
          },
          {
            "name": "platformFeeBps",
            "docs": [
              "Fee for vaults created from now on. Existing vaults keep their snapshot."
            ],
            "type": "u16"
          },
          {
            "name": "minClaimWindowSecs",
            "docs": [
              "Shortest claim window a rewards epoch may have."
            ],
            "type": "i64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "pendingAdmin",
            "docs": [
              "Set by update_platform; becomes admin only when it signs accept_admin.",
              "The default key means \"no transfer pending\"."
            ],
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "docs": [
              "Independent veto key: can cancel a rewards epoch and veto a pending",
              "rewards-authority change. Only the guardian itself can replace it; the",
              "admin cannot."
            ],
            "type": "pubkey"
          },
          {
            "name": "pendingRewardsAuthority",
            "docs": [
              "Proposed by the admin; takes effect only through",
              "apply_rewards_authority once `rewards_authority_effective_at` passed."
            ],
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthorityEffectiveAt",
            "type": "i64"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                64
              ]
            }
          }
        ]
      }
    },
    {
      "name": "platformInitialized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "guardian",
            "type": "pubkey"
          },
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "minClaimWindowSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "platformPaid",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "platformUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "pendingAdmin",
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "type": "pubkey"
          },
          {
            "name": "treasury",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "pendingRewardsAuthority",
            "type": "pubkey"
          },
          {
            "name": "rewardsAuthorityEffectiveAt",
            "type": "i64"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "minClaimWindowSecs",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "rewardClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "holder",
            "type": "pubkey"
          },
          {
            "name": "amount",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rewardEpoch",
      "docs": [
        "One holder-rewards distribution. PDA: [\"epoch\", vault, epoch_id (u64 LE)]."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "merkleRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "totalLamports",
            "type": "u64"
          },
          {
            "name": "claimedLamports",
            "type": "u64"
          },
          {
            "name": "numLeaves",
            "type": "u32"
          },
          {
            "name": "claimedCount",
            "type": "u32"
          },
          {
            "name": "postedAt",
            "type": "i64"
          },
          {
            "name": "claimStart",
            "docs": [
              "Claims are rejected before this time (challenge delay after posting)."
            ],
            "type": "i64"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          },
          {
            "name": "minLeafLamports",
            "docs": [
              "Smallest leaf the epoch pays: the rent-exempt minimum of an empty",
              "account at posting time. The tree builder must aggregate or carry over",
              "anything smaller."
            ],
            "type": "u64"
          },
          {
            "name": "payer",
            "docs": [
              "Paid the account's rent; gets it back when the epoch is expired."
            ],
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "claimedBitmap",
            "docs": [
              "One bit per leaf index."
            ],
            "type": "bytes"
          }
        ]
      }
    },
    {
      "name": "rewardsEpochCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "claimedLamports",
            "type": "u64"
          },
          {
            "name": "returnedLamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rewardsEpochExpired",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "claimedLamports",
            "type": "u64"
          },
          {
            "name": "returnedLamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rewardsEpochPosted",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "epoch",
            "type": "pubkey"
          },
          {
            "name": "epochId",
            "type": "u64"
          },
          {
            "name": "merkleRoot",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "totalLamports",
            "type": "u64"
          },
          {
            "name": "numLeaves",
            "type": "u32"
          },
          {
            "name": "claimStart",
            "type": "i64"
          },
          {
            "name": "expiresAt",
            "type": "i64"
          },
          {
            "name": "minLeafLamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "rulesArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "creatorWallet",
            "type": "pubkey"
          },
          {
            "name": "buybackBps",
            "type": "u16"
          },
          {
            "name": "holdersBps",
            "type": "u16"
          },
          {
            "name": "creatorBps",
            "type": "u16"
          },
          {
            "name": "buybackMaxSpendLamports",
            "type": "u64"
          },
          {
            "name": "buybackMinIntervalSecs",
            "type": "i64"
          },
          {
            "name": "buybackMaxSlippageBps",
            "type": "u16"
          },
          {
            "name": "lock",
            "docs": [
              "true = the rules can never be changed again."
            ],
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "rulesUpdated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "type": "pubkey"
          },
          {
            "name": "buybackBps",
            "type": "u16"
          },
          {
            "name": "holdersBps",
            "type": "u16"
          },
          {
            "name": "creatorBps",
            "type": "u16"
          },
          {
            "name": "buybackMaxSpendLamports",
            "type": "u64"
          },
          {
            "name": "buybackMinIntervalSecs",
            "type": "i64"
          },
          {
            "name": "buybackMaxSlippageBps",
            "type": "u16"
          },
          {
            "name": "locked",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "updatePlatformArgs",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "newAdmin",
            "docs": [
              "Proposes a new admin; it takes over only by signing accept_admin."
            ],
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "treasury",
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "rewardsAuthority",
            "docs": [
              "Proposes a new rewards authority; it takes over only through",
              "apply_rewards_authority after REWARDS_AUTHORITY_TIMELOCK_SECS."
            ],
            "type": {
              "option": "pubkey"
            }
          },
          {
            "name": "platformFeeBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "minClaimWindowSecs",
            "type": {
              "option": "i64"
            }
          }
        ]
      }
    },
    {
      "name": "vault",
      "docs": [
        "Per-coin rules and accounting. PDA: [\"vault\", mint].",
        "",
        "The lamports themselves sit on the inbox PDA [\"inbox\", mint], a system-owned",
        "account with no data that is the coin's `creator` on pump.fun. The numbers",
        "below say how those lamports are earmarked."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "docs": [
              "The launcher. May change rules until `locked`, runs the dev buy."
            ],
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "docs": [
              "Receives the creator bucket and the vested dev tokens."
            ],
            "type": "pubkey"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "inboxBump",
            "type": "u8"
          },
          {
            "name": "locked",
            "docs": [
              "Once true the rules below can never change again."
            ],
            "type": "bool"
          },
          {
            "name": "platformFeeBps",
            "docs": [
              "Snapshot of Platform.platform_fee_bps at init. Taken first."
            ],
            "type": "u16"
          },
          {
            "name": "buybackBps",
            "docs": [
              "Split of what is left after the platform fee. Sums to 10000."
            ],
            "type": "u16"
          },
          {
            "name": "holdersBps",
            "type": "u16"
          },
          {
            "name": "creatorBps",
            "type": "u16"
          },
          {
            "name": "buybackMaxSpendLamports",
            "type": "u64"
          },
          {
            "name": "buybackMinIntervalSecs",
            "type": "i64"
          },
          {
            "name": "buybackMaxSlippageBps",
            "type": "u16"
          },
          {
            "name": "buybackLamports",
            "type": "u64"
          },
          {
            "name": "rewardsLamports",
            "docs": [
              "Holder rewards not yet assigned to an epoch."
            ],
            "type": "u64"
          },
          {
            "name": "rewardsReservedLamports",
            "docs": [
              "Holder rewards assigned to open epochs and not yet claimed."
            ],
            "type": "u64"
          },
          {
            "name": "creatorLamports",
            "type": "u64"
          },
          {
            "name": "platformLamports",
            "type": "u64"
          },
          {
            "name": "devBuyPendingLamports",
            "docs": [
              "Launcher's deposit for the dev buy, not fee income."
            ],
            "type": "u64"
          },
          {
            "name": "totalCollectedLamports",
            "type": "u64"
          },
          {
            "name": "totalBuybackSpentLamports",
            "type": "u64"
          },
          {
            "name": "totalTokensBurned",
            "type": "u64"
          },
          {
            "name": "totalRewardsClaimedLamports",
            "type": "u64"
          },
          {
            "name": "totalCreatorPaidLamports",
            "type": "u64"
          },
          {
            "name": "totalPlatformPaidLamports",
            "type": "u64"
          },
          {
            "name": "lastBuybackTs",
            "type": "i64"
          },
          {
            "name": "nextEpoch",
            "type": "u64"
          },
          {
            "name": "devCliffSecs",
            "type": "i64"
          },
          {
            "name": "devVestingSecs",
            "type": "i64"
          },
          {
            "name": "devBuyDone",
            "type": "bool"
          },
          {
            "name": "devLockStartTs",
            "type": "i64"
          },
          {
            "name": "devLockedTokens",
            "type": "u64"
          },
          {
            "name": "devReleasedTokens",
            "type": "u64"
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "active",
            "docs": [
              "True once the program has checked that the coin exists on pump.fun,",
              "that its creator is this vault's inbox and that it is a coin type the",
              "vault can serve. Nothing is booked or paid before that."
            ],
            "type": "bool"
          },
          {
            "name": "lastEpochPostedAt",
            "docs": [
              "Rate limit for rewards epochs (one per challenge delay)."
            ],
            "type": "i64"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                64
              ]
            }
          }
        ]
      }
    },
    {
      "name": "vaultActivated",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "inbox",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "vaultClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "refundedLamports",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "vaultInitialized",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "mint",
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "inbox",
            "type": "pubkey"
          },
          {
            "name": "authority",
            "type": "pubkey"
          },
          {
            "name": "creatorWallet",
            "type": "pubkey"
          },
          {
            "name": "platformFeeBps",
            "type": "u16"
          },
          {
            "name": "buybackBps",
            "type": "u16"
          },
          {
            "name": "holdersBps",
            "type": "u16"
          },
          {
            "name": "creatorBps",
            "type": "u16"
          },
          {
            "name": "buybackMaxSpendLamports",
            "type": "u64"
          },
          {
            "name": "buybackMinIntervalSecs",
            "type": "i64"
          },
          {
            "name": "buybackMaxSlippageBps",
            "type": "u16"
          },
          {
            "name": "locked",
            "type": "bool"
          },
          {
            "name": "devBuyLamports",
            "type": "u64"
          },
          {
            "name": "devCliffSecs",
            "type": "i64"
          },
          {
            "name": "devVestingSecs",
            "type": "i64"
          }
        ]
      }
    }
  ]
};

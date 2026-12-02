/**
 * Program IDL in camelCase format in order to be used in JS/TS.
 *
 * Note that this is only a type helper and is not the actual IDL. The original
 * IDL can be found at `target/idl/veiled_venue.json`.
 */
export type VeiledVenue = {
  "address": "8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos",
  "metadata": {
    "name": "veiledVenue",
    "version": "0.1.0",
    "spec": "0.1.0",
    "description": "Veiled Markets on Solana: the native FPMM venue (markets, liquidity, resolution)"
  },
  "instructions": [
    {
      "name": "acceptAdmin",
      "docs": [
        "Admin transfer, step 2: signed by the proposed admin."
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
          "name": "newAdmin",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "applyConfig",
      "docs": [
        "Admin: apply the pending change once its timelock has passed."
      ],
      "discriminator": [
        121,
        42,
        53,
        8,
        51,
        150,
        105,
        249
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "cancelConfig",
      "docs": [
        "Admin: drop the pending change."
      ],
      "discriminator": [
        91,
        124,
        207,
        75,
        179,
        108,
        227,
        13
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "cancelMarket",
      "docs": [
        "Anyone, while the market is not resolved: cancel it, which opens refunds."
      ],
      "discriminator": [
        205,
        121,
        84,
        210,
        222,
        71,
        150,
        11
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "closeMarket",
      "docs": [
        "Anyone after the close time, or the trading closer early: stop trading on a market."
      ],
      "discriminator": [
        88,
        154,
        248,
        186,
        48,
        14,
        123,
        244
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "execute",
      "docs": [
        "The CPI entry point of the private actions (I-1). Requires `caller_authority` to sign (V7)."
      ],
      "discriminator": [
        130,
        221,
        242,
        154,
        13,
        193,
        189,
        29
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "The authority `VenueConfig.caller_authority` names (V7): `veiled`'s Authority PDA, signing through the CPI."
          ],
          "signer": true
        },
        {
          "name": "payer",
          "docs": [
            "Pays the rent of a new market (MKT_CREATE): the relayer, which signed the transaction. Unused otherwise."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "docs": [
            "Read as `VenueConfig` in the handler (owner and layout checked there)."
          ],
          "writable": true,
          "address": "fS5RpBUikiyLWo1ZCQ252aFmN3ix1bU4zJyVYNiejgB"
        },
        {
          "name": "vault",
          "writable": true,
          "address": "C5NwwBJ5CBtwayrKvRvYcwjmZp97VW2wEjWCURHuyNmz"
        },
        {
          "name": "market",
          "writable": true
        },
        {
          "name": "callerUsdc",
          "writable": true
        },
        {
          "name": "feeTo",
          "docs": [
            "the pool itself, F-01); kept in the ABI so the account order is fixed for every action."
          ],
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "call",
          "type": {
            "defined": {
              "name": "venueCall"
            }
          }
        }
      ]
    },
    {
      "name": "initialize",
      "docs": [
        "Create VenueConfig and the USDC vault. Only the program's upgrade authority may call it (once)."
      ],
      "discriminator": [
        175,
        175,
        109,
        31,
        13,
        152,
        155,
        237
      ],
      "accounts": [
        {
          "name": "admin",
          "docs": [
            "Must be the program's upgrade authority (prevents a front-run `initialize` after deploy)."
          ],
          "writable": true,
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true,
          "address": "C5NwwBJ5CBtwayrKvRvYcwjmZp97VW2wEjWCURHuyNmz"
        },
        {
          "name": "usdcMint"
        },
        {
          "name": "program",
          "address": "8SBHdDfBtEo9BniaiM7oi5gJFdVK2W5rZxYBjnknqNos"
        },
        {
          "name": "programData"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "initializeParams"
            }
          }
        }
      ]
    },
    {
      "name": "proposeAdmin",
      "docs": [
        "Admin transfer, step 1 (default pubkey cancels)."
      ],
      "discriminator": [
        121,
        214,
        199,
        212,
        87,
        39,
        117,
        234
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "newAdmin",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "proposeConfig",
      "docs": [
        "Admin: schedule a change of the fee, limit or resolution settings after the timelock."
      ],
      "discriminator": [
        163,
        247,
        238,
        160,
        236,
        129,
        153,
        160
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "update",
          "type": {
            "defined": {
              "name": "timelockedUpdate"
            }
          }
        }
      ]
    },
    {
      "name": "resolveAdmin",
      "docs": [
        "Admin: interim resolution, so Stage 1 markets settle before the vote/committee instructions exist."
      ],
      "discriminator": [
        66,
        40,
        103,
        181,
        235,
        93,
        64,
        85
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "winner",
          "type": "u8"
        }
      ]
    },
    {
      "name": "setGuardian",
      "docs": [
        "Guardian or admin: replace the guardian."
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
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "guardian",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "setPaused",
      "docs": [
        "Guardian or admin: pause or unpause an entry action (never an exit, D-8)."
      ],
      "discriminator": [
        91,
        60,
        125,
        192,
        176,
        225,
        166,
        218
      ],
      "accounts": [
        {
          "name": "signer",
          "signer": true
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "paused",
          "type": "bool"
        },
        {
          "name": "actions",
          "type": "u8"
        }
      ]
    },
    {
      "name": "setTradingCloser",
      "docs": [
        "Admin: replace the trading closer (the key that may close a market early)."
      ],
      "discriminator": [
        13,
        240,
        60,
        98,
        70,
        157,
        216,
        204
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "closer",
          "type": "pubkey"
        }
      ]
    },
    {
      "name": "withdrawFees",
      "docs": [
        "Admin: move the market's protocol fees to `to`. The vault is the only source."
      ],
      "discriminator": [
        198,
        212,
        171,
        109,
        144,
        215,
        174,
        89
      ],
      "accounts": [
        {
          "name": "admin",
          "signer": true,
          "relations": [
            "config"
          ]
        },
        {
          "name": "config",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "market",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  109,
                  97,
                  114,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "market.id",
                "account": "market"
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "venue",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  101,
                  110,
                  117,
                  101
                ]
              }
            ]
          }
        },
        {
          "name": "to",
          "writable": true,
          "address": "CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "market",
          "type": "pubkey"
        },
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "market",
      "discriminator": [
        219,
        190,
        213,
        55,
        0,
        227,
        198,
        154
      ]
    },
    {
      "name": "venueConfig",
      "discriminator": [
        103,
        139,
        42,
        228,
        129,
        55,
        72,
        230
      ]
    }
  ],
  "events": [
    {
      "name": "cancelled",
      "discriminator": [
        136,
        23,
        42,
        65,
        143,
        233,
        234,
        46
      ]
    },
    {
      "name": "configChanged",
      "discriminator": [
        147,
        25,
        86,
        98,
        98,
        77,
        78,
        192
      ]
    },
    {
      "name": "liquidityChanged",
      "discriminator": [
        132,
        132,
        193,
        214,
        12,
        99,
        40,
        28
      ]
    },
    {
      "name": "marketCreated",
      "discriminator": [
        88,
        184,
        130,
        231,
        226,
        84,
        6,
        58
      ]
    },
    {
      "name": "marketTraded",
      "discriminator": [
        190,
        247,
        41,
        175,
        106,
        236,
        53,
        89
      ]
    },
    {
      "name": "resolved",
      "discriminator": [
        148,
        46,
        187,
        66,
        35,
        1,
        255,
        147
      ]
    }
  ],
  "errors": [
    {
      "code": 6000,
      "name": "badConfig",
      "msg": "Invalid configuration value"
    },
    {
      "code": 6001,
      "name": "notAdmin",
      "msg": "Signer is not the admin"
    },
    {
      "code": 6002,
      "name": "notGuardian",
      "msg": "Signer is not the guardian or the admin"
    },
    {
      "code": 6003,
      "name": "notPendingAdmin",
      "msg": "Signer is not the pending admin"
    },
    {
      "code": 6004,
      "name": "notUpgradeAuthority",
      "msg": "Signer is not the program's upgrade authority"
    },
    {
      "code": 6005,
      "name": "noPendingConfig",
      "msg": "No configuration change is pending"
    },
    {
      "code": 6006,
      "name": "timelockNotExpired",
      "msg": "The configuration timelock has not expired"
    },
    {
      "code": 6007,
      "name": "notCallerAuthority",
      "msg": "The caller is not the configured caller authority"
    },
    {
      "code": 6008,
      "name": "badVault",
      "msg": "The vault is not the venue's USDC vault"
    },
    {
      "code": 6009,
      "name": "badMint",
      "msg": "The USDC mint is not the vault's mint"
    },
    {
      "code": 6010,
      "name": "overflow",
      "msg": "Arithmetic overflow"
    },
    {
      "code": 6011,
      "name": "badAction",
      "msg": "Unknown action"
    },
    {
      "code": 6012,
      "name": "missingMarket",
      "msg": "This action needs the market account"
    },
    {
      "code": 6013,
      "name": "marketMismatch",
      "msg": "The market is not the one named"
    },
    {
      "code": 6014,
      "name": "missingCallerAuthority",
      "msg": "The caller authority must sign"
    },
    {
      "code": 6015,
      "name": "badExtra",
      "msg": "The action's extra bytes are malformed"
    },
    {
      "code": 6016,
      "name": "marketNotActive",
      "msg": "Market is not active"
    },
    {
      "code": 6017,
      "name": "marketEnded",
      "msg": "Market has ended"
    },
    {
      "code": 6018,
      "name": "marketResolved",
      "msg": "Market is resolved"
    },
    {
      "code": 6019,
      "name": "notResolved",
      "msg": "Market is not resolved yet"
    },
    {
      "code": 6020,
      "name": "notCancelled",
      "msg": "Market is not cancelled"
    },
    {
      "code": 6021,
      "name": "badOutcome",
      "msg": "Outcome is not valid for this market"
    },
    {
      "code": 6022,
      "name": "badOutcomeCount",
      "msg": "Outcomes must be between 2 and 4"
    },
    {
      "code": 6023,
      "name": "badCloseTime",
      "msg": "Close time must be in the future"
    },
    {
      "code": 6024,
      "name": "badResolutionDeadline",
      "msg": "Resolution deadline must be after the close time"
    },
    {
      "code": 6025,
      "name": "badMetadataHash",
      "msg": "Metadata hash must not be zero"
    },
    {
      "code": 6026,
      "name": "badMarketId",
      "msg": "Market id does not match the metadata hash"
    },
    {
      "code": 6027,
      "name": "marketExists",
      "msg": "Market already exists"
    },
    {
      "code": 6028,
      "name": "belowMinTrade",
      "msg": "Amount is below min_trade"
    },
    {
      "code": 6029,
      "name": "belowMinLiquidity",
      "msg": "Amount is below min_liquidity"
    },
    {
      "code": 6030,
      "name": "slippage",
      "msg": "Slippage: output below min_output"
    },
    {
      "code": 6031,
      "name": "buyTooLarge",
      "msg": "Buy exceeds max_buy_bps of the market's reserves"
    },
    {
      "code": 6032,
      "name": "mathError",
      "msg": "The market maker math refused this trade"
    },
    {
      "code": 6033,
      "name": "insufficientCollateral",
      "msg": "The market does not hold enough collateral"
    },
    {
      "code": 6034,
      "name": "nothingToWithdraw",
      "msg": "Nothing to withdraw"
    },
    {
      "code": 6035,
      "name": "badTokenAccount",
      "msg": "The token account is not a USDC account of the expected owner"
    },
    {
      "code": 6036,
      "name": "paused",
      "msg": "The action is paused"
    },
    {
      "code": 6037,
      "name": "tradingOpen",
      "msg": "Trading is still open"
    },
    {
      "code": 6038,
      "name": "notTradingCloser",
      "msg": "Only the trading closer may close early, and only with early close enabled"
    },
    {
      "code": 6039,
      "name": "alreadyClosed",
      "msg": "The market is already closed"
    },
    {
      "code": 6040,
      "name": "alreadyWon",
      "msg": "The winner was already set"
    },
    {
      "code": 6041,
      "name": "cannotCancel",
      "msg": "Markets can only be cancelled before they are resolved"
    },
    {
      "code": 6042,
      "name": "transfer",
      "msg": "Token transfer failed"
    },
    {
      "code": 6043,
      "name": "lamports",
      "msg": "Lamport transfer failed"
    }
  ],
  "types": [
    {
      "name": "cancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "configChanged",
      "docs": [
        "A configuration field changed (or a pending change was proposed, applied or cancelled)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "field",
            "type": "string"
          }
        ]
      }
    },
    {
      "name": "initializeParams",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "cluster",
            "type": "u8"
          },
          {
            "name": "guardian",
            "type": "pubkey"
          },
          {
            "name": "tradingCloser",
            "docs": [
              "The key that may close a market before its close time (the default key never matches a signer)."
            ],
            "type": "pubkey"
          },
          {
            "name": "callerAuthority",
            "docs": [
              "The pubkey whose signature `execute` requires: on devnet, `veiled`'s Authority PDA."
            ],
            "type": "pubkey"
          },
          {
            "name": "protocolFeeBps",
            "type": "u16"
          },
          {
            "name": "creatorFeeBps",
            "type": "u16"
          },
          {
            "name": "lpFeeBps",
            "type": "u16"
          },
          {
            "name": "minTrade",
            "type": "u64"
          },
          {
            "name": "minLiquidity",
            "type": "u64"
          },
          {
            "name": "maxBuyBps",
            "type": "u16"
          },
          {
            "name": "voteWindow",
            "type": "i64"
          },
          {
            "name": "disputeWindow",
            "type": "i64"
          },
          {
            "name": "disputedTimeout",
            "type": "i64"
          },
          {
            "name": "voteBond",
            "type": "u64"
          },
          {
            "name": "minVoters",
            "type": "u8"
          },
          {
            "name": "disputeBondMultiplier",
            "type": "u8"
          },
          {
            "name": "committeeQuorum",
            "type": "u8"
          },
          {
            "name": "resolverRewardBps",
            "type": "u16"
          },
          {
            "name": "winnerClaimPriority",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "liquidityChanged",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "added",
            "docs": [
              "Added (LP_ADD, CREATE) or removed (LP_WITHDRAW)."
            ],
            "type": "bool"
          },
          {
            "name": "usdc",
            "type": "u64"
          },
          {
            "name": "lp",
            "type": "u64"
          },
          {
            "name": "totalLp",
            "type": "u64"
          },
          {
            "name": "reserves",
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          }
        ]
      }
    },
    {
      "name": "market",
      "docs": [
        "One FPMM market, PDA `[\"market\", id]`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "id",
            "docs": [
              "Market id: the low 63 bits of the 256-bit big-endian integer `metadata_hash`",
              "(`u64::from_be_bytes(metadata_hash[24..32]) & (2^63 - 1)`), matching the SDK with no second hash."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "n",
            "type": "u8"
          },
          {
            "name": "status",
            "docs": [
              "STATUS_*; designed for the vote / dispute / committee stages (5–7) next."
            ],
            "type": "u8"
          },
          {
            "name": "winner",
            "docs": [
              "1-based winning outcome; 0 until resolved."
            ],
            "type": "u8"
          },
          {
            "name": "resolutionFlags",
            "docs": [
              "FLAG_* bits."
            ],
            "type": "u8"
          },
          {
            "name": "reserves",
            "docs": [
              "Market maker reserves, one per outcome (slots >= n are 0)."
            ],
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "totalLp",
            "docs": [
              "LP units outstanding."
            ],
            "type": "u64"
          },
          {
            "name": "outcomeCollateral",
            "docs": [
              "Net collateral behind each outcome's shares: what a cancelled market refunds (T-1)."
            ],
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "outcomeShares",
            "docs": [
              "Shares outstanding per outcome (redeem and refund pay from these)."
            ],
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "traderCollateral",
            "docs": [
              "Collateral the traders put in, less what sells took out."
            ],
            "type": "u64"
          },
          {
            "name": "marketCredits",
            "docs": [
              "Everything the market holds: reserves' worth of liquidity plus fees, less payouts."
            ],
            "type": "u64"
          },
          {
            "name": "protocolFees",
            "docs": [
              "Protocol fees taken so far."
            ],
            "type": "u64"
          },
          {
            "name": "creatorFees",
            "docs": [
              "Creator fees taken so far. They belong to the LP pot (D-4)."
            ],
            "type": "u64"
          },
          {
            "name": "lpFees",
            "docs": [
              "LP fees taken so far (they stay in the pool and are part of market_credits)."
            ],
            "type": "u64"
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "resolvedAt",
            "docs": [
              "When the winner was set (0 until then): the winner-claim priority window runs from it."
            ],
            "type": "i64"
          },
          {
            "name": "closeTs",
            "docs": [
              "Trading ends."
            ],
            "type": "i64"
          },
          {
            "name": "resolutionDeadline",
            "docs": [
              "No vote may open after this."
            ],
            "type": "i64"
          },
          {
            "name": "metadataHash",
            "docs": [
              "The metadata body's hash; the body lives off chain (NEAR-PORT §2.3)."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "snapReserves",
            "docs": [
              "Reserves at the first trade in the current slot (K-1: parlay odds cannot be moved within a slot)."
            ],
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "snapSlot",
            "type": "u64"
          },
          {
            "name": "trades",
            "type": "u64"
          },
          {
            "name": "votingDeadline",
            "docs": [
              "Vote deadline (opened by the first vote)."
            ],
            "type": "i64"
          },
          {
            "name": "disputeDeadline",
            "type": "i64"
          },
          {
            "name": "bonds",
            "docs": [
              "Bonds per outcome."
            ],
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "totalVoters",
            "type": "u8"
          },
          {
            "name": "totalBonded",
            "type": "u64"
          },
          {
            "name": "tallyFinalized",
            "docs": [
              "The vote was counted."
            ],
            "type": "bool"
          },
          {
            "name": "votedOutcome",
            "docs": [
              "The outcome the vote counted."
            ],
            "type": "u8"
          },
          {
            "name": "refundsOwed",
            "docs": [
              "Sum of the trader refunds still owed (the collateral ledger's total, kept in step with it)."
            ],
            "type": "u64"
          },
          {
            "name": "reserved",
            "docs": [
              "Reserved for future fields: new fields are carved from this space, so the account size never changes.",
              "Must stay zero until a future field is carved out of it."
            ],
            "type": {
              "array": [
                "u8",
                128
              ]
            }
          }
        ]
      }
    },
    {
      "name": "marketCreated",
      "docs": [
        "A market was created (by private MKT_CREATE or by the public fallback)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "n",
            "type": "u8"
          },
          {
            "name": "metadataHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "resolutionDeadline",
            "type": "i64"
          },
          {
            "name": "liquidity",
            "docs": [
              "Initial liquidity, in micro-USDC."
            ],
            "type": "u64"
          },
          {
            "name": "lp",
            "docs": [
              "LP units minted to the creator."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "marketTraded",
      "docs": [
        "One trade (buy or sell) moved the reserves."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "outcome",
            "type": "u8"
          },
          {
            "name": "direction",
            "docs": [
              "1 = buy, 2 = sell."
            ],
            "type": "u8"
          },
          {
            "name": "usdc",
            "docs": [
              "USDC that entered the market (buy) or left it (sell)."
            ],
            "type": "u64"
          },
          {
            "name": "shares",
            "docs": [
              "Shares minted (buy) or burned (sell)."
            ],
            "type": "u64"
          },
          {
            "name": "reserves",
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "feeProtocol",
            "docs": [
              "The protocol, creator (LP pot) and LP fees of this trade."
            ],
            "type": "u64"
          },
          {
            "name": "feeCreator",
            "type": "u64"
          },
          {
            "name": "feeLp",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "resolved",
      "docs": [
        "A market got a winner: by admin, vote or committee."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "winner",
            "type": "u8"
          },
          {
            "name": "by",
            "docs": [
              "1 = admin, 2 = vote, 3 = committee."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "timelockedUpdate",
      "docs": [
        "Settings that can block or tax exits, so they change only after the timelock. `None` = unchanged."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "protocolFeeBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "creatorFeeBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "lpFeeBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "minTrade",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "minLiquidity",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "maxBuyBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "voteWindow",
            "type": {
              "option": "i64"
            }
          },
          {
            "name": "disputeWindow",
            "type": {
              "option": "i64"
            }
          },
          {
            "name": "disputedTimeout",
            "type": {
              "option": "i64"
            }
          },
          {
            "name": "voteBond",
            "type": {
              "option": "u64"
            }
          },
          {
            "name": "minVoters",
            "type": {
              "option": "u8"
            }
          },
          {
            "name": "disputeBondMultiplier",
            "type": {
              "option": "u8"
            }
          },
          {
            "name": "committeeQuorum",
            "type": {
              "option": "u8"
            }
          },
          {
            "name": "resolverRewardBps",
            "type": {
              "option": "u16"
            }
          },
          {
            "name": "winnerClaimPriority",
            "type": {
              "option": "i64"
            }
          }
        ]
      }
    },
    {
      "name": "venueCall",
      "docs": [
        "The I-1 call: what a private action asks the venue to do."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "action",
            "type": "u8"
          },
          {
            "name": "amountIn",
            "docs": [
              "USDC in (BUY, LP_ADD, CREATE: already in the vault when this runs), shares in (SELL, REDEEM, REFUND), LP",
              "units in (LP_WITHDRAW)."
            ],
            "type": "u64"
          },
          {
            "name": "side",
            "docs": [
              "Outcome 1..4 (0 for the LP and create actions)."
            ],
            "type": "u8"
          },
          {
            "name": "minOutput",
            "docs": [
              "Slippage bound: min shares (BUY), min USDC (SELL, LP_WITHDRAW), min LP (LP_ADD, CREATE)."
            ],
            "type": "u64"
          },
          {
            "name": "extra",
            "docs": [
              "MKT_CREATE: `n u8 || close_ts i64 LE || resolution_deadline i64 LE || metadata_hash [32]`. Empty otherwise."
            ],
            "type": "bytes"
          }
        ]
      }
    },
    {
      "name": "venueConfig",
      "docs": [
        "Global configuration, PDA `[\"venue\"]`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "type": "u8"
          },
          {
            "name": "cluster",
            "docs": [
              "1 devnet, 2 mainnet, 3 localnet: selects the config timelock. Immutable."
            ],
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "vaultBump",
            "type": "u8"
          },
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "pendingAdmin",
            "docs": [
              "Set by `propose_admin`, cleared by `accept_admin`. Default = none."
            ],
            "type": "pubkey"
          },
          {
            "name": "guardian",
            "docs": [
              "May pause and unpause."
            ],
            "type": "pubkey"
          },
          {
            "name": "callerAuthority",
            "docs": [
              "The pubkey whose signature `execute` requires (V7). Set once in `initialize`, never changeable."
            ],
            "type": "pubkey"
          },
          {
            "name": "usdcMint",
            "docs": [
              "USDC mint of the vault."
            ],
            "type": "pubkey"
          },
          {
            "name": "vault",
            "type": "pubkey"
          },
          {
            "name": "tradingCloser",
            "docs": [
              "The key that may close a market before its close time (NEAR's trading closer, e.g. the AI resolver)."
            ],
            "type": "pubkey"
          },
          {
            "name": "protocolFeeBps",
            "type": "u16"
          },
          {
            "name": "creatorFeeBps",
            "docs": [
              "The creator share. It accrues to the market's LP pot, never to a public wallet (D-4)."
            ],
            "type": "u16"
          },
          {
            "name": "lpFeeBps",
            "type": "u16"
          },
          {
            "name": "minTrade",
            "type": "u64"
          },
          {
            "name": "minLiquidity",
            "type": "u64"
          },
          {
            "name": "maxBuyBps",
            "docs": [
              "A buy may spend at most this share of the market's reserves (F-05)."
            ],
            "type": "u16"
          },
          {
            "name": "paused",
            "type": "u8"
          },
          {
            "name": "voteWindow",
            "docs": [
              "Seconds a vote window runs."
            ],
            "type": "i64"
          },
          {
            "name": "disputeWindow",
            "docs": [
              "Seconds the dispute window runs after the vote window."
            ],
            "type": "i64"
          },
          {
            "name": "disputedTimeout",
            "docs": [
              "Seconds a disputed market may sit before it is cancelled."
            ],
            "type": "i64"
          },
          {
            "name": "voteBond",
            "docs": [
              "Bond a vote needs (micro-USDC)."
            ],
            "type": "u64"
          },
          {
            "name": "minVoters",
            "docs": [
              "Votes needed for a quorum."
            ],
            "type": "u8"
          },
          {
            "name": "disputeBondMultiplier",
            "docs": [
              "A dispute bond must be at least this multiple of the total bonded."
            ],
            "type": "u8"
          },
          {
            "name": "committeeQuorum",
            "docs": [
              "Committee votes needed."
            ],
            "type": "u8"
          },
          {
            "name": "resolverRewardBps",
            "docs": [
              "The resolver's share of a market's protocol fees (basis points)."
            ],
            "type": "u16"
          },
          {
            "name": "winnerClaimPriority",
            "docs": [
              "Seconds that winners have to claim before LP withdrawals and creator fees."
            ],
            "type": "i64"
          },
          {
            "name": "pendingEta",
            "docs": [
              "`pending_eta == 0`: nothing pending."
            ],
            "type": "i64"
          },
          {
            "name": "pending",
            "type": {
              "defined": {
                "name": "timelockedUpdate"
              }
            }
          },
          {
            "name": "reserved",
            "docs": [
              "Reserved for future fields: new fields are carved from this space, so the account size never changes.",
              "Must stay zero until a future field is carved out of it."
            ],
            "type": {
              "array": [
                "u8",
                128
              ]
            }
          }
        ]
      }
    }
  ]
};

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
      "name": "adminResolve",
      "docs": [
        "Admin (NEAR `governance_resolve`): write the committee's decision, or resolve a market nobody has bonded a",
        "vote on once trading is over."
      ],
      "discriminator": [
        90,
        215,
        29,
        95,
        17,
        61,
        118,
        229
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
      "name": "cancelLaunch",
      "docs": [
        "Admin: cancel a funding launch; every pledge withdraws in full."
      ],
      "discriminator": [
        120,
        69,
        17,
        7,
        41,
        48,
        40,
        37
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
          "name": "launch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  97,
                  117,
                  110,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "launch.marketId",
                "account": "launch"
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
        "Anyone, once the clock has cancelled the market (resolution deadline, committee timeout); the admin before a",
        "bonded vote has started. Opens refunds."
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
      "name": "cancelRound",
      "docs": [
        "Anyone after the close window, the admin at any time: cancel an unsettled round (stakes refund)."
      ],
      "discriminator": [
        82,
        70,
        134,
        54,
        46,
        96,
        148,
        8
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
          "name": "round",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  117,
                  110,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "round.roundId",
                "account": "turboRound"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "claimDisputeBond",
      "docs": [
        "The disputer, once the market is final: bond back (cancel) or bond + share (+ reward) when the dispute won."
      ],
      "discriminator": [
        127,
        162,
        218,
        170,
        108,
        227,
        231,
        180
      ],
      "accounts": [
        {
          "name": "disputer",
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
        },
        {
          "name": "disputerUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "claimVoterBond",
      "docs": [
        "The voter, once the market is final: bond back (cancel), bond + share of the losing bonds + resolver reward",
        "(win), or nothing (lose). Closes the Vote PDA to the voter."
      ],
      "discriminator": [
        182,
        118,
        78,
        88,
        32,
        99,
        118,
        80
      ],
      "accounts": [
        {
          "name": "voter",
          "docs": [
            "The voter; gets the Vote account's rent back (it is closed by the claim)."
          ],
          "writable": true,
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
        },
        {
          "name": "vote",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  111,
                  116,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "market"
              },
              {
                "kind": "account",
                "path": "voter"
              }
            ]
          }
        },
        {
          "name": "voterUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "closeCommitteeVote",
      "docs": [
        "A committee member, once the market is final: close their CommitteeVote for its rent."
      ],
      "discriminator": [
        29,
        5,
        247,
        147,
        30,
        68,
        159,
        193
      ],
      "accounts": [
        {
          "name": "member",
          "writable": true,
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
        },
        {
          "name": "cvote",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  118,
                  111,
                  116,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "market"
              },
              {
                "kind": "account",
                "path": "member"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "closeEvidencePot",
      "docs": [
        "Admin, once the market is final: the unearned subsidy back to the funder; claims keep working."
      ],
      "discriminator": [
        85,
        182,
        158,
        6,
        41,
        242,
        29,
        228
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
          "docs": [
            "The venue PDA: signs the vault transfer."
          ],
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
          "docs": [
            "Settled on use (N-22), so a market past its resolution deadline closes without a crank first."
          ],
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
          "name": "pot",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  118,
                  105,
                  100,
                  101,
                  110,
                  99,
                  101,
                  95,
                  112,
                  111,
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
          "name": "funderUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "closeMarket",
      "docs": [
        "Anyone after the close time; before it, the admin or the trading closer: stop trading on a market."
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
      "name": "closeRound",
      "docs": [
        "Anyone, once claims are done or timed out: fee pot to Treasury, rent to the opener."
      ],
      "discriminator": [
        149,
        14,
        81,
        88,
        230,
        226,
        234,
        37
      ],
      "accounts": [
        {
          "name": "round",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  117,
                  110,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "round.roundId",
                "account": "turboRound"
              }
            ]
          }
        },
        {
          "name": "opener",
          "writable": true
        },
        {
          "name": "config",
          "docs": [
            "The venue PDA: signs the vault transfer."
          ],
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
          "writable": true
        },
        {
          "name": "treasury",
          "writable": true,
          "address": "CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "closeTicket",
      "docs": [
        "Anyone: close a claimed or lost ticket, the rent back to its payer."
      ],
      "discriminator": [
        66,
        209,
        114,
        197,
        75,
        27,
        182,
        117
      ],
      "accounts": [
        {
          "name": "ticket",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  105,
                  99,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "ticket.ticketId",
                "account": "ticket"
              }
            ]
          }
        },
        {
          "name": "payer",
          "writable": true
        }
      ],
      "args": []
    },
    {
      "name": "closeTrading",
      "docs": [
        "Admin, or the trading closer on a market open to early close: end trading now, with evidence (≤ 300 B)."
      ],
      "discriminator": [
        31,
        69,
        161,
        86,
        90,
        124,
        230,
        175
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
      "args": [
        {
          "name": "evidence",
          "type": "string"
        }
      ]
    },
    {
      "name": "committeeVoteResolve",
      "docs": [
        "A committee member: vote on an escalated dispute (CommitteeVote PDA `[\"cvote\", market, member]`)."
      ],
      "discriminator": [
        122,
        45,
        90,
        217,
        202,
        165,
        7,
        67
      ],
      "accounts": [
        {
          "name": "member",
          "docs": [
            "A committee member; pays the CommitteeVote account's rent."
          ],
          "writable": true,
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
          "name": "committee",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  109,
                  109,
                  105,
                  116,
                  116,
                  101,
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
          "name": "cvote",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  118,
                  111,
                  116,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "market"
              },
              {
                "kind": "account",
                "path": "member"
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
          "name": "outcome",
          "type": "u8"
        }
      ]
    },
    {
      "name": "confirmResolution",
      "docs": [
        "Anyone, after an undisputed dispute window: make the voted outcome final."
      ],
      "discriminator": [
        46,
        204,
        148,
        68,
        212,
        147,
        158,
        84
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "Anyone (named in the events as the actor)."
          ],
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
      "name": "disputeResolution",
      "docs": [
        "Any wallet, during the dispute window: dispute the voted outcome with `multiplier × total_bonded` USDC."
      ],
      "discriminator": [
        89,
        169,
        106,
        71,
        131,
        77,
        122,
        232
      ],
      "accounts": [
        {
          "name": "disputer",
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
        },
        {
          "name": "disputerUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "outcome",
          "type": "u8"
        }
      ]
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
      "name": "finalizeCommitteeVote",
      "docs": [
        "Anyone: count the committee votes passed as remaining accounts; one outcome at the quorum decides."
      ],
      "discriminator": [
        249,
        175,
        116,
        94,
        219,
        162,
        168,
        23
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "Anyone."
          ],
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
          "name": "committee",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  109,
                  109,
                  105,
                  116,
                  116,
                  101,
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
      "name": "finalizeVotes",
      "docs": [
        "Anyone: count a vote whose window closed with its quorum."
      ],
      "discriminator": [
        128,
        235,
        61,
        11,
        90,
        13,
        194,
        71
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "Anyone (named in the events as the actor)."
          ],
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
      "name": "fundParlayPool",
      "docs": [
        "Admin: USDC from the admin's token account into the vault, booked to the parlay pool."
      ],
      "discriminator": [
        32,
        12,
        223,
        101,
        145,
        26,
        209,
        180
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
          "name": "globals",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  114,
                  108,
                  97,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "adminUsdc",
          "writable": true
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": [
        {
          "name": "amount",
          "type": "u64"
        }
      ]
    },
    {
      "name": "graduateLaunch",
      "docs": [
        "Anyone, before the funding deadline: once the pledges reach the threshold with each side at 5 % or more,",
        "create the Market at the pledged odds."
      ],
      "discriminator": [
        49,
        31,
        22,
        11,
        201,
        190,
        128,
        183
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Anyone (the keeper or the relayer): pays the market's rent."
          ],
          "writable": true,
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
          "name": "launch",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  108,
                  97,
                  117,
                  110,
                  99,
                  104
                ]
              },
              {
                "kind": "account",
                "path": "launch.marketId",
                "account": "launch"
              }
            ]
          }
        },
        {
          "name": "market",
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
      "name": "initParlay",
      "docs": [
        "Admin, once: create the parlay globals `[\"parlay\"]` (empty pool)."
      ],
      "discriminator": [
        48,
        106,
        87,
        120,
        176,
        213,
        113,
        71
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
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
          "name": "globals",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  114,
                  108,
                  97,
                  121
                ]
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
          "name": "params",
          "type": {
            "defined": {
              "name": "parlayParams"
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
      "name": "initiateEscalation",
      "docs": [
        "Anyone: send a dispute to the committee now (it goes there by itself at the dispute timeout)."
      ],
      "discriminator": [
        170,
        144,
        102,
        234,
        6,
        48,
        162,
        78
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "Anyone (named in the events as the actor)."
          ],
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
      "name": "judgeEvidence",
      "docs": [
        "The pot's judge, in commit order and before the close time: judge item `index` (forecasts before and after)."
      ],
      "discriminator": [
        113,
        251,
        252,
        86,
        252,
        190,
        251,
        49
      ],
      "accounts": [
        {
          "name": "judge",
          "signer": true
        },
        {
          "name": "market",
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
          "name": "pot",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  118,
                  105,
                  100,
                  101,
                  110,
                  99,
                  101,
                  95,
                  112,
                  111,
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
          "name": "item",
          "docs": [
            "The pot's next item in commit order. The program loads it itself (owner, discriminator, PDA), so an item",
            "committed before `prepaid` existed (168 bytes) is judged too. (This typed field is built only for the IDL, which",
            "then lists the EvidenceItem layout; the program's field is the unchecked one.)"
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  118,
                  105,
                  100,
                  101,
                  110,
                  99,
                  101,
                  95,
                  105,
                  116,
                  101,
                  109
                ]
              },
              {
                "kind": "account",
                "path": "item.itemId",
                "account": "evidenceItem"
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "index",
          "type": "u32"
        },
        {
          "name": "pRefresh",
          "type": {
            "array": [
              "u16",
              4
            ]
          }
        },
        {
          "name": "pAfter",
          "type": {
            "array": [
              "u16",
              4
            ]
          }
        },
        {
          "name": "verdict",
          "type": "u8"
        },
        {
          "name": "receiptHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "openEvidencePot",
      "docs": [
        "Admin, once per open market: create its evidence pot `[\"evidence_pot\", market_id]`, the subsidy into the vault."
      ],
      "discriminator": [
        88,
        52,
        49,
        13,
        168,
        130,
        68,
        55
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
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
          "name": "pot",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  118,
                  105,
                  100,
                  101,
                  110,
                  99,
                  101,
                  95,
                  112,
                  111,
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
          "name": "adminUsdc",
          "writable": true
        },
        {
          "name": "vault",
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
          "name": "stake",
          "type": "u64"
        },
        {
          "name": "subsidy",
          "type": "u64"
        },
        {
          "name": "cutoff",
          "type": "i64"
        },
        {
          "name": "judge",
          "type": "pubkey"
        },
        {
          "name": "p0",
          "type": {
            "array": [
              "u16",
              4
            ]
          }
        }
      ]
    },
    {
      "name": "openRound",
      "docs": [
        "Anyone: open `symbol`'s round at `open_ts`, the baseline read from the feed's oracle account (Pyth or Chainlink)."
      ],
      "discriminator": [
        66,
        235,
        123,
        240,
        8,
        35,
        185,
        159
      ],
      "accounts": [
        {
          "name": "opener",
          "docs": [
            "Anyone (the keeper): pays the round's rent and gets it back from `close_round`."
          ],
          "writable": true,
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
          "name": "feed",
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  100
                ]
              },
              {
                "kind": "arg",
                "path": "symbol"
              }
            ]
          }
        },
        {
          "name": "priceUpdate",
          "docs": [
            "verification and age are checked by `oracle::read_price`."
          ]
        },
        {
          "name": "round",
          "writable": true
        },
        {
          "name": "systemProgram",
          "address": "11111111111111111111111111111111"
        }
      ],
      "args": [
        {
          "name": "symbol",
          "type": "string"
        },
        {
          "name": "openTs",
          "type": "i64"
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
      "name": "proposeLaunch",
      "docs": [
        "Anyone (the API's relayer): propose a Yes/No market that opens once the crowd funds `threshold`."
      ],
      "discriminator": [
        148,
        129,
        120,
        229,
        254,
        119,
        42,
        73
      ],
      "accounts": [
        {
          "name": "payer",
          "docs": [
            "Pays the launch's rent and is recorded as its proposer."
          ],
          "writable": true,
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
          "name": "launch",
          "writable": true
        },
        {
          "name": "market"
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
              "name": "launchParams"
            }
          }
        }
      ]
    },
    {
      "name": "refreshForecast",
      "docs": [
        "The pot's judge, with no item pending and before the close time: move the forecast on public information."
      ],
      "discriminator": [
        248,
        59,
        4,
        68,
        13,
        236,
        100,
        116
      ],
      "accounts": [
        {
          "name": "judge",
          "signer": true
        },
        {
          "name": "market",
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
          "name": "pot",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  118,
                  105,
                  100,
                  101,
                  110,
                  99,
                  101,
                  95,
                  112,
                  111,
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
          "name": "p",
          "type": {
            "array": [
              "u16",
              4
            ]
          }
        },
        {
          "name": "receiptHash",
          "type": {
            "array": [
              "u8",
              32
            ]
          }
        }
      ]
    },
    {
      "name": "resolveAdmin",
      "docs": [
        "The Stage 1 name of `admin_resolve`: the same handler and accounts, so there is one admin path to a winner."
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
      "name": "setCommittee",
      "docs": [
        "Admin: replace the committee (1..=15 members, quorum above half) at `[\"committee\"]`."
      ],
      "discriminator": [
        197,
        116,
        137,
        105,
        6,
        92,
        129,
        215
      ],
      "accounts": [
        {
          "name": "admin",
          "docs": [
            "The admin; pays the Committee account's rent the first time."
          ],
          "writable": true,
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
        },
        {
          "name": "committee",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  99,
                  111,
                  109,
                  109,
                  105,
                  116,
                  116,
                  101,
                  101
                ]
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
          "name": "members",
          "type": {
            "vec": "pubkey"
          }
        },
        {
          "name": "quorum",
          "type": "u8"
        }
      ]
    },
    {
      "name": "setCreationFee",
      "docs": [
        "Admin: the fee every MKT_CREATE pays into the new market's protocol fee pot (≤ 100 USDC; immediate)."
      ],
      "discriminator": [
        30,
        100,
        118,
        0,
        113,
        56,
        97,
        70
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
          "name": "fee",
          "type": "u64"
        }
      ]
    },
    {
      "name": "setEarlyClose",
      "docs": [
        "Admin: open a market to, or withdraw it from, early close by the trading closer."
      ],
      "discriminator": [
        225,
        237,
        66,
        254,
        70,
        215,
        110,
        73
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
          "name": "allowed",
          "type": "bool"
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
      "name": "setParlayConfig",
      "docs": [
        "Admin: replace the pool's settings (open tickets keep their payout and fee)."
      ],
      "discriminator": [
        235,
        240,
        228,
        206,
        33,
        65,
        38,
        84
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
          "name": "globals",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  114,
                  108,
                  97,
                  121
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "parlayParams"
            }
          }
        }
      ]
    },
    {
      "name": "setParlayLeg",
      "docs": [
        "Admin: approve or withdraw a market as a parlay leg, with its payout cap (bps of depth, 0 = default)."
      ],
      "discriminator": [
        251,
        215,
        164,
        87,
        176,
        151,
        18,
        58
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
          "name": "approved",
          "type": "bool"
        },
        {
          "name": "capBps",
          "type": "u16"
        }
      ]
    },
    {
      "name": "setParlayRisk",
      "docs": [
        "Admin: the house margin per leg (≤ 2,000 bps) and the aggregate cap per leg market (bps of depth, 0 = none)."
      ],
      "discriminator": [
        228,
        128,
        225,
        166,
        176,
        181,
        255,
        66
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
          "name": "globals",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  114,
                  108,
                  97,
                  121
                ]
              }
            ]
          }
        }
      ],
      "args": [
        {
          "name": "legMarginBps",
          "type": "u16"
        },
        {
          "name": "legExposureCapBps",
          "type": "u16"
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
      "name": "setTurboFeed",
      "docs": [
        "Admin: create or replace a symbol's turbo feed (oracle account, feed id, duration, close window, enabled)."
      ],
      "discriminator": [
        144,
        28,
        178,
        163,
        60,
        181,
        57,
        185
      ],
      "accounts": [
        {
          "name": "admin",
          "writable": true,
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
          "name": "feed",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  102,
                  101,
                  101,
                  100
                ]
              },
              {
                "kind": "arg",
                "path": "symbol"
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
          "name": "symbol",
          "type": "string"
        },
        {
          "name": "params",
          "type": {
            "defined": {
              "name": "turboFeedParams"
            }
          }
        }
      ]
    },
    {
      "name": "settleMarket",
      "docs": [
        "Anyone: write the stage the clock has reached (return data: the status byte)."
      ],
      "discriminator": [
        193,
        153,
        95,
        216,
        166,
        6,
        144,
        217
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "Anyone (named in the events as the actor)."
          ],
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
      "name": "settleRound",
      "docs": [
        "Anyone, inside the close window: settle a round on its own oracle account's price."
      ],
      "discriminator": [
        40,
        101,
        18,
        1,
        31,
        129,
        52,
        77
      ],
      "accounts": [
        {
          "name": "round",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  114,
                  111,
                  117,
                  110,
                  100
                ]
              },
              {
                "kind": "account",
                "path": "round.roundId",
                "account": "turboRound"
              }
            ]
          }
        },
        {
          "name": "priceUpdate"
        }
      ],
      "args": []
    },
    {
      "name": "settleTicket",
      "docs": [
        "Anyone: settle an active ticket from its leg markets (remaining accounts, in order) and release its exposure."
      ],
      "discriminator": [
        201,
        80,
        119,
        145,
        208,
        184,
        168,
        70
      ],
      "accounts": [
        {
          "name": "signer",
          "docs": [
            "Anyone (recorded as the actor of the legs' settle events)."
          ],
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
          "name": "globals",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  114,
                  108,
                  97,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "ticket",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  116,
                  105,
                  99,
                  107,
                  101,
                  116
                ]
              },
              {
                "kind": "account",
                "path": "ticket.ticketId",
                "account": "ticket"
              }
            ]
          }
        }
      ],
      "args": []
    },
    {
      "name": "sweepEvidencePot",
      "docs": [
        "Anyone, on a closed pot once every item has claimed or 30 days after the market became final: what the pot",
        "still holds (forfeits, dust, unclaimed items) to `veiled`'s Treasury USDC; unclaimed items stop claiming."
      ],
      "discriminator": [
        242,
        123,
        32,
        104,
        165,
        219,
        83,
        227
      ],
      "accounts": [
        {
          "name": "caller",
          "docs": [
            "Anyone: the sweep only moves what no claim can take any more, and only to Treasury."
          ],
          "signer": true
        },
        {
          "name": "config",
          "docs": [
            "The venue PDA: signs the vault transfer."
          ],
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
          "docs": [
            "Final already: `close_evidence_pot` settled it and wrote the result."
          ],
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
          "name": "pot",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  101,
                  118,
                  105,
                  100,
                  101,
                  110,
                  99,
                  101,
                  95,
                  112,
                  111,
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
          "name": "to",
          "docs": [
            "handler."
          ],
          "writable": true,
          "address": "CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "voteOutcome",
      "docs": [
        "Any wallet, once trading is over: a bonded vote (USDC into the vault; Vote PDA `[\"vote\", market, voter]`)."
      ],
      "discriminator": [
        59,
        39,
        35,
        227,
        240,
        234,
        137,
        103
      ],
      "accounts": [
        {
          "name": "voter",
          "docs": [
            "The voter: signs, pays the Vote account's rent, and bonds from `voter_usdc`."
          ],
          "writable": true,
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
        },
        {
          "name": "vote",
          "docs": [
            "One per voter per market. `init_if_needed` so that a second vote fails with `AlreadyVoted`."
          ],
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  118,
                  111,
                  116,
                  101
                ]
              },
              {
                "kind": "account",
                "path": "market"
              },
              {
                "kind": "account",
                "path": "voter"
              }
            ]
          }
        },
        {
          "name": "voterUsdc",
          "writable": true
        },
        {
          "name": "vault",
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
          "name": "outcome",
          "type": "u8"
        },
        {
          "name": "evidence",
          "type": "string"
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
    },
    {
      "name": "withdrawParlayFees",
      "docs": [
        "Admin: the parlay win fees to `veiled`'s Treasury USDC."
      ],
      "discriminator": [
        179,
        55,
        10,
        223,
        80,
        204,
        198,
        223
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
          "docs": [
            "The venue PDA: signs the vault transfer."
          ],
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
          "name": "globals",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  114,
                  108,
                  97,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "treasury",
          "writable": true,
          "address": "CpNd5VxBvNnvbmF4wGQiZgN2uyc9m2TNCiLPM6jLgw85"
        },
        {
          "name": "tokenProgram",
          "address": "TokenkegQfeZyiNwAJbNbGKPFXCWuBvf9Ss623VQ5DA"
        }
      ],
      "args": []
    },
    {
      "name": "withdrawParlayPool",
      "docs": [
        "Admin: pool USDC above 110 % of the exposure to `veiled`'s Treasury USDC."
      ],
      "discriminator": [
        223,
        133,
        80,
        142,
        194,
        196,
        85,
        157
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
          "docs": [
            "The venue PDA: signs the vault transfer."
          ],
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
          "name": "globals",
          "writable": true,
          "pda": {
            "seeds": [
              {
                "kind": "const",
                "value": [
                  112,
                  97,
                  114,
                  108,
                  97,
                  121
                ]
              }
            ]
          }
        },
        {
          "name": "vault",
          "writable": true
        },
        {
          "name": "treasury",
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
          "name": "amount",
          "type": "u64"
        }
      ]
    }
  ],
  "accounts": [
    {
      "name": "committee",
      "discriminator": [
        96,
        136,
        210,
        244,
        137,
        110,
        178,
        104
      ]
    },
    {
      "name": "committeeVote",
      "discriminator": [
        132,
        172,
        30,
        100,
        88,
        102,
        119,
        109
      ]
    },
    {
      "name": "evidenceItem",
      "discriminator": [
        80,
        159,
        172,
        194,
        152,
        195,
        174,
        227
      ]
    },
    {
      "name": "evidencePot",
      "discriminator": [
        166,
        13,
        231,
        140,
        202,
        11,
        53,
        96
      ]
    },
    {
      "name": "launch",
      "discriminator": [
        144,
        51,
        51,
        163,
        206,
        85,
        213,
        38
      ]
    },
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
      "name": "parlayGlobals",
      "discriminator": [
        83,
        38,
        167,
        183,
        74,
        197,
        107,
        138
      ]
    },
    {
      "name": "ticket",
      "discriminator": [
        41,
        228,
        24,
        165,
        78,
        90,
        235,
        200
      ]
    },
    {
      "name": "turboFeed",
      "discriminator": [
        79,
        227,
        189,
        216,
        42,
        16,
        238,
        76
      ]
    },
    {
      "name": "turboRound",
      "discriminator": [
        108,
        218,
        230,
        61,
        201,
        99,
        158,
        204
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
    },
    {
      "name": "vote",
      "discriminator": [
        96,
        91,
        104,
        57,
        145,
        35,
        172,
        155
      ]
    }
  ],
  "events": [
    {
      "name": "bondClaimed",
      "discriminator": [
        4,
        151,
        48,
        253,
        112,
        78,
        238,
        101
      ]
    },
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
      "name": "committeeDecided",
      "discriminator": [
        194,
        149,
        195,
        25,
        50,
        232,
        0,
        251
      ]
    },
    {
      "name": "committeeSet",
      "discriminator": [
        239,
        180,
        39,
        35,
        179,
        101,
        105,
        50
      ]
    },
    {
      "name": "committeeVoted",
      "discriminator": [
        144,
        196,
        8,
        86,
        26,
        207,
        2,
        221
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
      "name": "creationFeeSet",
      "discriminator": [
        83,
        157,
        199,
        228,
        234,
        75,
        35,
        32
      ]
    },
    {
      "name": "disputed",
      "discriminator": [
        186,
        235,
        91,
        209,
        148,
        93,
        152,
        217
      ]
    },
    {
      "name": "earlyCloseSet",
      "discriminator": [
        245,
        247,
        214,
        78,
        9,
        175,
        222,
        246
      ]
    },
    {
      "name": "escalated",
      "discriminator": [
        153,
        201,
        57,
        104,
        173,
        28,
        97,
        244
      ]
    },
    {
      "name": "evidenceAdvanced",
      "discriminator": [
        66,
        98,
        130,
        157,
        214,
        1,
        129,
        110
      ]
    },
    {
      "name": "evidenceClaimed",
      "discriminator": [
        57,
        254,
        129,
        204,
        98,
        104,
        9,
        150
      ]
    },
    {
      "name": "evidenceCommitted",
      "discriminator": [
        173,
        187,
        101,
        39,
        38,
        229,
        18,
        150
      ]
    },
    {
      "name": "evidenceJudged",
      "discriminator": [
        96,
        228,
        128,
        76,
        191,
        228,
        60,
        171
      ]
    },
    {
      "name": "evidencePotClosed",
      "discriminator": [
        149,
        20,
        167,
        150,
        133,
        123,
        66,
        24
      ]
    },
    {
      "name": "evidencePotOpened",
      "discriminator": [
        29,
        235,
        132,
        133,
        214,
        233,
        33,
        161
      ]
    },
    {
      "name": "evidencePotSwept",
      "discriminator": [
        145,
        50,
        78,
        117,
        45,
        51,
        55,
        141
      ]
    },
    {
      "name": "forecastRefreshed",
      "discriminator": [
        66,
        6,
        44,
        17,
        221,
        204,
        183,
        215
      ]
    },
    {
      "name": "launchCancelled",
      "discriminator": [
        210,
        90,
        18,
        45,
        176,
        239,
        185,
        155
      ]
    },
    {
      "name": "launchExited",
      "discriminator": [
        173,
        55,
        131,
        9,
        5,
        105,
        63,
        15
      ]
    },
    {
      "name": "launchGraduated",
      "discriminator": [
        79,
        140,
        188,
        70,
        185,
        121,
        130,
        216
      ]
    },
    {
      "name": "launchPledged",
      "discriminator": [
        93,
        19,
        156,
        117,
        28,
        241,
        118,
        97
      ]
    },
    {
      "name": "launchProposed",
      "discriminator": [
        208,
        107,
        220,
        158,
        219,
        137,
        126,
        214
      ]
    },
    {
      "name": "launchWithdrawn",
      "discriminator": [
        41,
        77,
        154,
        179,
        140,
        45,
        191,
        173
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
      "name": "parlayConfigSet",
      "discriminator": [
        157,
        171,
        12,
        159,
        188,
        23,
        226,
        174
      ]
    },
    {
      "name": "parlayLegSet",
      "discriminator": [
        216,
        246,
        132,
        65,
        166,
        72,
        11,
        62
      ]
    },
    {
      "name": "parlayPlaced",
      "discriminator": [
        201,
        205,
        131,
        219,
        13,
        107,
        101,
        71
      ]
    },
    {
      "name": "parlayPoolChanged",
      "discriminator": [
        246,
        54,
        33,
        226,
        31,
        224,
        165,
        246
      ]
    },
    {
      "name": "parlayRiskSet",
      "discriminator": [
        89,
        83,
        68,
        53,
        26,
        88,
        142,
        26
      ]
    },
    {
      "name": "parlaySettled",
      "discriminator": [
        143,
        27,
        37,
        15,
        205,
        154,
        47,
        216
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
    },
    {
      "name": "roundCancelled",
      "discriminator": [
        238,
        141,
        105,
        175,
        182,
        158,
        15,
        7
      ]
    },
    {
      "name": "roundClosed",
      "discriminator": [
        45,
        243,
        28,
        22,
        132,
        70,
        175,
        226
      ]
    },
    {
      "name": "roundOpened",
      "discriminator": [
        99,
        173,
        228,
        72,
        142,
        57,
        109,
        178
      ]
    },
    {
      "name": "roundSettled",
      "discriminator": [
        249,
        225,
        66,
        54,
        157,
        200,
        234,
        222
      ]
    },
    {
      "name": "ticketClosed",
      "discriminator": [
        48,
        69,
        175,
        107,
        31,
        27,
        141,
        71
      ]
    },
    {
      "name": "tradingClosed",
      "discriminator": [
        21,
        138,
        45,
        233,
        21,
        15,
        120,
        202
      ]
    },
    {
      "name": "turboBet",
      "discriminator": [
        34,
        176,
        148,
        22,
        198,
        199,
        194,
        196
      ]
    },
    {
      "name": "turboClaimed",
      "discriminator": [
        254,
        53,
        10,
        236,
        138,
        10,
        176,
        159
      ]
    },
    {
      "name": "turboFeedSet",
      "discriminator": [
        104,
        128,
        74,
        49,
        108,
        226,
        185,
        152
      ]
    },
    {
      "name": "voted",
      "discriminator": [
        189,
        74,
        101,
        127,
        109,
        214,
        95,
        130
      ]
    },
    {
      "name": "votesCounted",
      "discriminator": [
        9,
        19,
        157,
        64,
        143,
        240,
        31,
        251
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
      "msg": "Amount is below min_liquidity (a new market: below creation_fee + min_liquidity)"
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
    },
    {
      "code": 6044,
      "name": "turboBadSymbol",
      "msg": "Turbo: the symbol must be 1-16 printable ASCII bytes"
    },
    {
      "code": 6045,
      "name": "turboBadFeed",
      "msg": "Turbo: the feed settings are out of bounds"
    },
    {
      "code": 6046,
      "name": "turboFeedDisabled",
      "msg": "Turbo: the feed is disabled"
    },
    {
      "code": 6047,
      "name": "turboBadPriceAccount",
      "msg": "Turbo: the price account is not the feed's Pyth PriceUpdateV2 account, owned by the Pyth receiver"
    },
    {
      "code": 6048,
      "name": "turboBadPriceUpdate",
      "msg": "Turbo: the price account does not parse as a PriceUpdateV2"
    },
    {
      "code": 6049,
      "name": "turboWrongFeedId",
      "msg": "Turbo: the price update is for another feed"
    },
    {
      "code": 6050,
      "name": "turboPartialPrice",
      "msg": "Turbo: the price update is only partially verified"
    },
    {
      "code": 6051,
      "name": "turboStalePrice",
      "msg": "Turbo: the baseline price is older than 60 s"
    },
    {
      "code": 6052,
      "name": "turboBadPrice",
      "msg": "Turbo: the price is not positive or its confidence is wider than price/200"
    },
    {
      "code": 6053,
      "name": "turboPriceMove",
      "msg": "Turbo: the price moved by more than half the baseline"
    },
    {
      "code": 6054,
      "name": "turboExpoMismatch",
      "msg": "Turbo: the close price has another exponent than the baseline"
    },
    {
      "code": 6055,
      "name": "turboBadOpenTime",
      "msg": "Turbo: open_ts must be aligned to the feed's duration and within 60 s of now"
    },
    {
      "code": 6056,
      "name": "turboRoundExists",
      "msg": "Turbo: the round already exists"
    },
    {
      "code": 6057,
      "name": "turboRoundMismatch",
      "msg": "Turbo: the account is not the round named"
    },
    {
      "code": 6058,
      "name": "turboRoundNotActive",
      "msg": "Turbo: the round is not active"
    },
    {
      "code": 6059,
      "name": "turboBettingClosed",
      "msg": "Turbo: betting on this round has closed"
    },
    {
      "code": 6060,
      "name": "turboRoundNotEnded",
      "msg": "Turbo: the round has not reached its close time"
    },
    {
      "code": 6061,
      "name": "turboPriceTooEarly",
      "msg": "Turbo: the price was published before the round's close time"
    },
    {
      "code": 6062,
      "name": "turboPriceTooLate",
      "msg": "Turbo: the price was published after the round's close window"
    },
    {
      "code": 6063,
      "name": "turboWindowClosed",
      "msg": "Turbo: the round's close window has passed; it can only be cancelled"
    },
    {
      "code": 6064,
      "name": "turboWindowOpen",
      "msg": "Turbo: the close window is still open; only the admin may cancel now"
    },
    {
      "code": 6065,
      "name": "turboNotSettled",
      "msg": "Turbo: the round is not settled or cancelled"
    },
    {
      "code": 6066,
      "name": "turboNotWinner",
      "msg": "Turbo: only the winning side is paid"
    },
    {
      "code": 6067,
      "name": "turboOverclaim",
      "msg": "Turbo: the claim exceeds the stake still owed on this side"
    },
    {
      "code": 6068,
      "name": "turboClaimsOutstanding",
      "msg": "Turbo: stakes are still owed and the claim timeout has not passed"
    },
    {
      "code": 6069,
      "name": "evidenceTooLong",
      "msg": "Evidence is longer than 300 bytes"
    },
    {
      "code": 6070,
      "name": "alreadyVoted",
      "msg": "This account has already voted on this market"
    },
    {
      "code": 6071,
      "name": "wrongStage",
      "msg": "The market is not at the stage this call needs"
    },
    {
      "code": 6072,
      "name": "resolutionExpired",
      "msg": "The resolution deadline has passed"
    },
    {
      "code": 6073,
      "name": "votingClosed",
      "msg": "The vote window has closed"
    },
    {
      "code": 6074,
      "name": "votingOpen",
      "msg": "The vote window is still open"
    },
    {
      "code": 6075,
      "name": "noQuorum",
      "msg": "The vote has not reached its quorum"
    },
    {
      "code": 6076,
      "name": "tooManyVoters",
      "msg": "A market holds at most 255 votes"
    },
    {
      "code": 6077,
      "name": "alreadyDisputed",
      "msg": "The market is already disputed"
    },
    {
      "code": 6078,
      "name": "sameOutcome",
      "msg": "The dispute must propose another outcome than the voted one"
    },
    {
      "code": 6079,
      "name": "disputeWindowOpen",
      "msg": "The dispute window is still open"
    },
    {
      "code": 6080,
      "name": "notCommittee",
      "msg": "Signer is not on the committee"
    },
    {
      "code": 6081,
      "name": "badCommittee",
      "msg": "Committee must have 1 to 15 distinct members and a quorum above half of them"
    },
    {
      "code": 6082,
      "name": "notEscalated",
      "msg": "The dispute is not with the committee"
    },
    {
      "code": 6083,
      "name": "alreadyEscalated",
      "msg": "The dispute is already with the committee"
    },
    {
      "code": 6084,
      "name": "committeeDecided",
      "msg": "The committee has already decided"
    },
    {
      "code": 6085,
      "name": "noMajority",
      "msg": "No outcome has the committee quorum alone"
    },
    {
      "code": 6086,
      "name": "badCommitteeVote",
      "msg": "A committee vote account is not valid for this market"
    },
    {
      "code": 6087,
      "name": "notFinal",
      "msg": "The market is not resolved or cancelled yet"
    },
    {
      "code": 6088,
      "name": "alreadyClaimed",
      "msg": "Already claimed"
    },
    {
      "code": 6089,
      "name": "notDisputer",
      "msg": "Signer is not the disputer"
    },
    {
      "code": 6090,
      "name": "losingDispute",
      "msg": "The dispute lost: its bond was slashed"
    },
    {
      "code": 6091,
      "name": "voteInProgress",
      "msg": "A bonded vote has started: only the vote, a dispute or the committee decides now"
    },
    {
      "code": 6092,
      "name": "parlayDisabled",
      "msg": "Parlay: the house pool is not enabled"
    },
    {
      "code": 6093,
      "name": "parlayMinStake",
      "msg": "Parlay: the stake is below min_stake"
    },
    {
      "code": 6094,
      "name": "parlayLegCount",
      "msg": "Parlay: a ticket has 2 to 4 legs"
    },
    {
      "code": 6095,
      "name": "parlayLegAccounts",
      "msg": "Parlay: the leg accounts are not the ticket's (count, order or market), or a buy's legs are not writable"
    },
    {
      "code": 6096,
      "name": "parlayDuplicateLeg",
      "msg": "Parlay: two legs on the same market"
    },
    {
      "code": 6097,
      "name": "parlayLegNotApproved",
      "msg": "Parlay: the market is not an approved parlay leg"
    },
    {
      "code": 6098,
      "name": "parlayLegClosed",
      "msg": "Parlay: the leg market is not open for trading"
    },
    {
      "code": 6099,
      "name": "parlayLegOdds",
      "msg": "Parlay: a leg's odds must be above 1x and at most 100x"
    },
    {
      "code": 6100,
      "name": "parlayCombinedOdds",
      "msg": "Parlay: the combined odds exceed max_combined_odds_bps"
    },
    {
      "code": 6101,
      "name": "parlayMaxPayout",
      "msg": "Parlay: the payout exceeds max_payout"
    },
    {
      "code": 6102,
      "name": "parlayPoolCapacity",
      "msg": "Parlay: the pool would hold less than 110% of its exposure"
    },
    {
      "code": 6103,
      "name": "parlayLegLiquidity",
      "msg": "Parlay: the payout exceeds the leg cap of a leg's depth"
    },
    {
      "code": 6104,
      "name": "parlayBadTicket",
      "msg": "Parlay: the account is not the ticket of these legs and nullifier"
    },
    {
      "code": 6105,
      "name": "parlayTicketExists",
      "msg": "Parlay: the ticket already exists"
    },
    {
      "code": 6106,
      "name": "parlayBadGlobals",
      "msg": "Parlay: the account is not the parlay globals"
    },
    {
      "code": 6107,
      "name": "parlayNotFinal",
      "msg": "Parlay: a leg is not final yet"
    },
    {
      "code": 6108,
      "name": "ticketLost",
      "msg": "Parlay: a leg lost; the ticket pays nothing"
    },
    {
      "code": 6109,
      "name": "parlayAlreadyClaimed",
      "msg": "Parlay: the ticket was already claimed"
    },
    {
      "code": 6110,
      "name": "parlayAlreadySettled",
      "msg": "Parlay: the ticket is already settled"
    },
    {
      "code": 6111,
      "name": "parlayWrongAmount",
      "msg": "Parlay: a claim spends the whole ticket note (amount = payout)"
    },
    {
      "code": 6112,
      "name": "parlayPoolReserved",
      "msg": "Parlay: the withdrawal would leave the pool below 110% of its exposure"
    },
    {
      "code": 6113,
      "name": "parlayTicketOpen",
      "msg": "Parlay: the ticket still owes a claim"
    },
    {
      "code": 6114,
      "name": "evidenceBadForecast",
      "msg": "Evidence: a forecast is n values in basis points summing to 10,000, the rest zero"
    },
    {
      "code": 6115,
      "name": "evidenceBadParams",
      "msg": "Evidence: a pot needs a stake, a subsidy and a judge"
    },
    {
      "code": 6116,
      "name": "evidenceBadCutoff",
      "msg": "Evidence: the cutoff must be after now and no later than the market's close time, on an open market"
    },
    {
      "code": 6117,
      "name": "evidenceBadPot",
      "msg": "Evidence: not this market's evidence pot (accounts: [pot, market])"
    },
    {
      "code": 6118,
      "name": "evidenceBadItem",
      "msg": "Evidence: not the item of this pot (or not the item at this index)"
    },
    {
      "code": 6119,
      "name": "evidenceItemExists",
      "msg": "Evidence: the item already exists"
    },
    {
      "code": 6120,
      "name": "evidenceNotJudge",
      "msg": "Evidence: only the pot's judge may post forecasts"
    },
    {
      "code": 6121,
      "name": "evidenceItemPending",
      "msg": "Evidence: an item waits for its judgement"
    },
    {
      "code": 6122,
      "name": "evidenceOutOfOrder",
      "msg": "Evidence: items are judged once, strictly in commit order"
    },
    {
      "code": 6123,
      "name": "evidenceBadVerdict",
      "msg": "Evidence: a verdict is 1-4, and any verdict but NEW keeps p_after == p_refresh"
    },
    {
      "code": 6124,
      "name": "evidenceJudgingOver",
      "msg": "Evidence: judging ended at the market's close time"
    },
    {
      "code": 6125,
      "name": "evidenceCutoffPassed",
      "msg": "Evidence: commits ended at the pot's cutoff"
    },
    {
      "code": 6126,
      "name": "evidenceWrongStake",
      "msg": "Evidence: the amount must be the pot's stake (a claim spends the whole rest of the note: the stake less any advance)"
    },
    {
      "code": 6127,
      "name": "evidenceBadContentHash",
      "msg": "Evidence: the content hash must not be zero"
    },
    {
      "code": 6128,
      "name": "evidenceAlreadyClaimed",
      "msg": "Evidence: the item was already claimed"
    },
    {
      "code": 6129,
      "name": "evidencePotClosed",
      "msg": "Evidence: the pot is already closed"
    },
    {
      "code": 6130,
      "name": "evidenceNoAdvance",
      "msg": "Evidence: an advance needs a NEW verdict and a market that is not final yet, and pays more than zero"
    },
    {
      "code": 6131,
      "name": "evidenceAdvanceTaken",
      "msg": "Evidence: this item already took its advance"
    },
    {
      "code": 6132,
      "name": "evidenceWrongAdvance",
      "msg": "Evidence: an advance spends exactly the advance's amount of the note (evidence::math::advance)"
    },
    {
      "code": 6133,
      "name": "parlayLegOddsTooLow",
      "msg": "Parlay: a leg's odds after the house margin must be above 1x"
    },
    {
      "code": 6134,
      "name": "parlayLegExposure",
      "msg": "Parlay: the open tickets on a leg market would pay more than its aggregate cap of depth"
    },
    {
      "code": 6135,
      "name": "evidencePotSwept",
      "msg": "Evidence: the pot was swept to Treasury; its unclaimed items can no longer claim"
    },
    {
      "code": 6136,
      "name": "evidencePotOpen",
      "msg": "Evidence: only a closed pot is swept"
    },
    {
      "code": 6137,
      "name": "evidenceSweepTooEarly",
      "msg": "Evidence: a sweep waits until every item has claimed or EVIDENCE_SWEEP_DELAY has passed since the market became final"
    },
    {
      "code": 6138,
      "name": "launchMismatch",
      "msg": "Launch: not the launch PDA of its market id"
    },
    {
      "code": 6139,
      "name": "launchExists",
      "msg": "Launch: the launch already exists"
    },
    {
      "code": 6140,
      "name": "launchBadFunding",
      "msg": "Launch: the funding deadline must be 1 hour to 14 days from now"
    },
    {
      "code": 6141,
      "name": "launchBadThreshold",
      "msg": "Launch: the threshold must be at least 100 USDC and 20 times the creation fee"
    },
    {
      "code": 6142,
      "name": "launchNotFunding",
      "msg": "Launch: the launch is not funding (graduated or cancelled)"
    },
    {
      "code": 6143,
      "name": "launchExpired",
      "msg": "Launch: the funding deadline has passed"
    },
    {
      "code": 6144,
      "name": "launchMinPledge",
      "msg": "Launch: a pledge is at least 1 USDC"
    },
    {
      "code": 6145,
      "name": "launchBelowThreshold",
      "msg": "Launch: the pledges have not reached the threshold"
    },
    {
      "code": 6146,
      "name": "launchSideTooSmall",
      "msg": "Launch: each side needs at least 5 % of the pledges"
    },
    {
      "code": 6147,
      "name": "launchAlreadyGraduated",
      "msg": "Launch: graduated; a pledge exits through its market once that is final"
    },
    {
      "code": 6148,
      "name": "launchOverWithdraw",
      "msg": "Launch: the withdrawal exceeds the side's pledges"
    },
    {
      "code": 6149,
      "name": "launchExitTooEarly",
      "msg": "Launch: an exit waits for the winner-claim priority window"
    }
  ],
  "types": [
    {
      "name": "bondClaimed",
      "docs": [
        "A bond was claimed (N-23): returned in full on a cancel, with its pro-rata share of the losing bonds and of the",
        "resolver reward on a win (`advance::voter_reward`); 0 for a losing vote (its Vote account is closed for the rent)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "claimant",
            "type": "pubkey"
          },
          {
            "name": "kind",
            "docs": [
              "`CLAIM_VOTE` or `CLAIM_DISPUTE`."
            ],
            "type": "u8"
          },
          {
            "name": "outcome",
            "type": "u8"
          },
          {
            "name": "bond",
            "type": "u64"
          },
          {
            "name": "slashShare",
            "docs": [
              "Share of the losing bonds (K-2)."
            ],
            "type": "u64"
          },
          {
            "name": "reward",
            "docs": [
              "Pro-rata share (by stake) of the resolver reward set aside at resolution."
            ],
            "type": "u64"
          },
          {
            "name": "paid",
            "docs": [
              "USDC sent: bond + slash share + reward (0 when the bond was slashed)."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "cancelled",
      "docs": [
        "A market was cancelled: refunds by collateral open (T-1) and every bond is returned in full."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "actor",
            "docs": [
              "The signer of the instruction that wrote the cancel."
            ],
            "type": "pubkey"
          },
          {
            "name": "reason",
            "docs": [
              "`CANCEL_*`: 1 = admin, 2 = resolution deadline without a counted vote, 3 = the committee did not act."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "committee",
      "docs": [
        "The resolution committee, PDA `[\"committee\"]`: 1..=15 distinct members and a quorum above half of them, so two",
        "outcomes can never both reach it (NEAR `check_committee`)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "quorum",
            "type": "u8"
          },
          {
            "name": "members",
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "updatedAt",
            "type": "i64"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "committeeDecided",
      "docs": [
        "The committee reached its quorum on one outcome; `advance` applies it (the next touch writes `Resolved`)."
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
            "name": "votes",
            "docs": [
              "Votes counted (members still on the committee)."
            ],
            "type": "u8"
          },
          {
            "name": "decidedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "committeeSet",
      "docs": [
        "The committee was replaced."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "members",
            "type": {
              "vec": "pubkey"
            }
          },
          {
            "name": "quorum",
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "committeeVote",
      "docs": [
        "A committee member's vote, PDA `[\"cvote\", market, member]` (N-21). `finalize_committee_vote` recounts these,",
        "so a member replaced by `set_committee` stops counting (NEAR)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "member",
            "type": "pubkey"
          },
          {
            "name": "outcome",
            "type": "u8"
          },
          {
            "name": "votedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "committeeVoted",
      "docs": [
        "A committee member's vote (N-21)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "member",
            "type": "pubkey"
          },
          {
            "name": "outcome",
            "type": "u8"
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
      "name": "creationFeeSet",
      "docs": [
        "The admin set `VenueConfig.creation_fee` (micro-USDC, at most `MAX_CREATION_FEE`; immediate, no timelock)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "fee",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "disputed",
      "docs": [
        "The voted outcome was disputed (N-20)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "disputer",
            "type": "pubkey"
          },
          {
            "name": "originalOutcome",
            "type": "u8"
          },
          {
            "name": "proposedOutcome",
            "type": "u8"
          },
          {
            "name": "bond",
            "docs": [
              "Micro-USDC moved from the disputer into the vault: `dispute_bond_multiplier × total_bonded`."
            ],
            "type": "u64"
          },
          {
            "name": "disputedAt",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "earlyCloseSet",
      "docs": [
        "The admin opened (or withdrew) a market to early close by the trading closer."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "allowed",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "escalated",
      "docs": [
        "The market went to the committee (manually, by the dispute timeout, or by a tied vote)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "actor",
            "type": "pubkey"
          },
          {
            "name": "reason",
            "docs": [
              "`ESCALATE_*`: 1 = `initiate_escalation`, 2 = dispute timeout (T-2), 3 = tied vote (R-5)."
            ],
            "type": "u8"
          },
          {
            "name": "escalatedAt",
            "type": "i64"
          },
          {
            "name": "committeeDeadline",
            "docs": [
              "The committee must decide by then, or the market is cancelled."
            ],
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "evidenceAdvanced",
      "docs": [
        "An item judged NEW took its advance before the market was final (design §3.5): `amount` now, the rest of its payout",
        "at the final claim."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pot",
            "type": "pubkey"
          },
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "itemId",
            "type": "u64"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "balance",
            "docs": [
              "The pot's balance after the advance."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "evidenceClaimed",
      "docs": [
        "EVIDENCE_CLAIM paid an item (its stake back on a cancelled market or an unjudged item)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pot",
            "type": "pubkey"
          },
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "itemId",
            "type": "u64"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "winner",
            "docs": [
              "The market's winner; 0 when it was cancelled."
            ],
            "type": "u8"
          },
          {
            "name": "judged",
            "type": "bool"
          },
          {
            "name": "delta",
            "docs": [
              "Δ for the winner (0 when cancelled or unjudged)."
            ],
            "type": "i64"
          },
          {
            "name": "paid",
            "type": "u64"
          },
          {
            "name": "balance",
            "docs": [
              "The pot's balance after the payout."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "evidenceCommitted",
      "docs": [
        "EVIDENCE_COMMIT created an item (its content is off chain until the cutoff; the hash binds it)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pot",
            "type": "pubkey"
          },
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "itemId",
            "type": "u64"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "contentHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "committedAt",
            "type": "i64"
          },
          {
            "name": "committedSlot",
            "type": "u64"
          },
          {
            "name": "balance",
            "docs": [
              "The pot's balance after the stake."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "evidenceItem",
      "docs": [
        "One committed item: its content hash (the content itself is off chain until the cutoff), the judge's verdict and",
        "what it moved. The kind-7 note `(7, item_id, 0, stake)` stands for it in the pool."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "itemId",
            "docs": [
              "At byte offset 8 (where `Market.id` sits), so `veiled`'s `market_id_of` reads the note asset unchanged: the",
              "low 63 bits of `sha256(\"veiled-evidence\" ‖ market_id LE ‖ nf1)` (big-endian bytes 24..32)."
            ],
            "type": "u64"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "index",
            "docs": [
              "Commit order within the pot."
            ],
            "type": "u32"
          },
          {
            "name": "contentHash",
            "docs": [
              "sha256 of the canonical content JSON (`recipient` of the commit, bound by the proof)."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "committedSlot",
            "type": "u64"
          },
          {
            "name": "committedAt",
            "type": "i64"
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "verdict",
            "docs": [
              "0 until judged, then a `VERDICT_*`."
            ],
            "type": "u8"
          },
          {
            "name": "judged",
            "type": "bool"
          },
          {
            "name": "delta",
            "docs": [
              "Δ(o) = Q(p_after, o) − Q(p_refresh, o) per outcome (slot o−1), scaled 1e8; zero unless the verdict is NEW."
            ],
            "type": {
              "array": [
                "i64",
                4
              ]
            }
          },
          {
            "name": "pRefresh",
            "type": {
              "array": [
                "u16",
                4
              ]
            }
          },
          {
            "name": "pAfter",
            "type": {
              "array": [
                "u16",
                4
              ]
            }
          },
          {
            "name": "receiptHash",
            "docs": [
              "sha256 of the judge's published reasoning for this item."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "claimed",
            "type": "bool"
          },
          {
            "name": "bump",
            "docs": [
              "The PDA bump (not in the design's list; appended at the end so every listed field keeps its offset)."
            ],
            "type": "u8"
          },
          {
            "name": "prepaid",
            "docs": [
              "What the item took as an advance before its market was final (design §3.5); its final claim pays the rest. An",
              "item committed before this field existed is `EVIDENCE_ITEM_LEGACY_LEN` bytes long and reads it as 0."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "evidenceJudged",
      "docs": [
        "The judge judged item `index`: its verdict, the forecasts around it and what it moved per outcome."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pot",
            "type": "pubkey"
          },
          {
            "name": "item",
            "type": "pubkey"
          },
          {
            "name": "itemId",
            "type": "u64"
          },
          {
            "name": "index",
            "type": "u32"
          },
          {
            "name": "verdict",
            "type": "u8"
          },
          {
            "name": "pRefresh",
            "type": {
              "array": [
                "u16",
                4
              ]
            }
          },
          {
            "name": "pAfter",
            "type": {
              "array": [
                "u16",
                4
              ]
            }
          },
          {
            "name": "delta",
            "docs": [
              "Δ(o) per outcome (slot o−1), scaled 1e8."
            ],
            "type": {
              "array": [
                "i64",
                4
              ]
            }
          },
          {
            "name": "receiptHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "pos",
            "docs": [
              "The pot's running sums after this item."
            ],
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "neg",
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
      "name": "evidencePot",
      "docs": [
        "One pot per venue market: its terms, the judge's running forecast, and what the judged items moved per outcome.",
        "`balance` is USDC the vault holds for this pot (the subsidy, plus every stake, less every payout, the funder's",
        "refund and a sweep to Treasury): the venue's solvency rule counts it with the markets' books."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "marketId",
            "docs": [
              "The venue market (also at byte offset 8, like `Market.id`)."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "n",
            "docs": [
              "The market's outcome count (2-4): the forecasts' length."
            ],
            "type": "u8"
          },
          {
            "name": "judge",
            "docs": [
              "The only key that may post forecasts (`refresh_forecast`, `judge_evidence`)."
            ],
            "type": "pubkey"
          },
          {
            "name": "funder",
            "docs": [
              "Who put the subsidy in, and gets back what the items did not earn (`close_evidence_pot`)."
            ],
            "type": "pubkey"
          },
          {
            "name": "stake",
            "docs": [
              "What one item puts at risk (micro-USDC): every commit is exactly this."
            ],
            "type": "u64"
          },
          {
            "name": "subsidy",
            "docs": [
              "B: the most the pot pays out beyond the stakes."
            ],
            "type": "u64"
          },
          {
            "name": "balance",
            "type": "u64"
          },
          {
            "name": "cutoff",
            "docs": [
              "Commits are taken while `now < cutoff` (≤ the market's close time)."
            ],
            "type": "i64"
          },
          {
            "name": "items",
            "docs": [
              "Items committed; the next commit gets this index."
            ],
            "type": "u32"
          },
          {
            "name": "judged",
            "docs": [
              "Items judged; the judge's next index (strictly in commit order)."
            ],
            "type": "u32"
          },
          {
            "name": "forecast",
            "docs": [
              "The judge's current forecast, bps over the first `n` slots."
            ],
            "type": {
              "array": [
                "u16",
                4
              ]
            }
          },
          {
            "name": "pos",
            "docs": [
              "Per outcome o (slot o−1): Σ max(Δ_i(o), 0) and Σ max(−Δ_i(o), 0) over the judged items, scaled 1e8."
            ],
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "neg",
            "type": {
              "array": [
                "u64",
                4
              ]
            }
          },
          {
            "name": "claimed",
            "docs": [
              "Items claimed. `sweep_evidence_pot` sets it to `items` (the unclaimed ones forfeit): an unclaimed item with",
              "`claimed == items` is how a claim knows the pot was swept."
            ],
            "type": "u32"
          },
          {
            "name": "closed",
            "docs": [
              "The funder took back the unearned subsidy; claims keep working."
            ],
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "evidencePotClosed",
      "docs": [
        "The funder took back the subsidy the items did not earn: `subsidy − gains_owed`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pot",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "winner",
            "docs": [
              "The market's winner; 0 when it was cancelled (every stake refunds, the whole subsidy returns)."
            ],
            "type": "u8"
          },
          {
            "name": "gainsOwed",
            "type": "u64"
          },
          {
            "name": "refunded",
            "type": "u64"
          },
          {
            "name": "funder",
            "type": "pubkey"
          },
          {
            "name": "balance",
            "docs": [
              "What stays for the claims (the forfeited parts and the dust stay too, until `sweep_evidence_pot`)."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "evidencePotOpened",
      "docs": [
        "The admin opened a market's evidence pot and moved the subsidy into the vault."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pot",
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
            "name": "judge",
            "type": "pubkey"
          },
          {
            "name": "funder",
            "type": "pubkey"
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "subsidy",
            "type": "u64"
          },
          {
            "name": "cutoff",
            "type": "i64"
          },
          {
            "name": "forecast",
            "docs": [
              "p0, bps."
            ],
            "type": {
              "array": [
                "u16",
                4
              ]
            }
          }
        ]
      }
    },
    {
      "name": "evidencePotSwept",
      "docs": [
        "`sweep_evidence_pot` moved what a closed pot still held (forfeits, rounding dust and the unclaimed items' share)",
        "to `veiled`'s Treasury USDC. The pot's unclaimed items can no longer claim."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pot",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "unclaimedItems",
            "docs": [
              "Items that had not claimed when the pot was swept (0 when every item had)."
            ],
            "type": "u32"
          }
        ]
      }
    },
    {
      "name": "forecastRefreshed",
      "docs": [
        "The judge moved the forecast on public information only (the \"house\" move, paid to nobody)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "pot",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "forecast",
            "type": {
              "array": [
                "u16",
                4
              ]
            }
          },
          {
            "name": "receiptHash",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "judged",
            "docs": [
              "Items judged so far (the refresh sits between item `judged − 1` and item `judged`)."
            ],
            "type": "u32"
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
      "name": "launch",
      "docs": [
        "One proposed market waiting for its pledges, PDA `[\"launch\", market_id u64 LE]`."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "marketId",
            "docs": [
              "The id the graduated Market gets (`derive_market_id(metadata_hash)`), at byte offset 8 where `Market.id` sits,",
              "so `veiled`'s `market_id_of` reads a launch note's asset unchanged."
            ],
            "type": "u64"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "status",
            "docs": [
              "LAUNCH_FUNDING, LAUNCH_GRADUATED or LAUNCH_CANCELLED."
            ],
            "type": "u8"
          },
          {
            "name": "metadataHash",
            "docs": [
              "Bound at propose; the Market inherits it."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "closeTs",
            "docs": [
              "The Market's times, checked at propose with MKT_CREATE's bounds."
            ],
            "type": "i64"
          },
          {
            "name": "resolutionDeadline",
            "type": "i64"
          },
          {
            "name": "fundingDeadline",
            "docs": [
              "Pledges and graduation stop here."
            ],
            "type": "i64"
          },
          {
            "name": "threshold",
            "docs": [
              "Gross micro-USDC needed to graduate."
            ],
            "type": "u64"
          },
          {
            "name": "pledged",
            "docs": [
              "Gross pledged per side now (index 0 Yes, 1 No); frozen at graduation."
            ],
            "type": {
              "array": [
                "u64",
                2
              ]
            }
          },
          {
            "name": "pledgeCount",
            "docs": [
              "Pledge actions so far (informational: withdrawals do not lower it)."
            ],
            "type": "u32"
          },
          {
            "name": "proposer",
            "docs": [
              "Paid `propose_launch` (the relayer, through the API): no fee and no rights."
            ],
            "type": "pubkey"
          },
          {
            "name": "createdAt",
            "type": "i64"
          },
          {
            "name": "graduatedAt",
            "type": "i64"
          },
          {
            "name": "launchFee",
            "docs": [
              "Booked into the market's protocol fees at graduation."
            ],
            "type": "u64"
          },
          {
            "name": "reserved",
            "docs": [
              "Zero, for later fields."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "launchCancelled",
      "docs": [
        "`cancel_launch` (admin): every pledge withdraws in full; `pledged` the totals still to withdraw."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "admin",
            "type": "pubkey"
          },
          {
            "name": "pledged",
            "type": {
              "array": [
                "u64",
                2
              ]
            }
          }
        ]
      }
    },
    {
      "name": "launchExited",
      "docs": [
        "An exit (TURBO_CLAIM against the final market): `units` of a side's launch note paid `shares_paid` (the winning",
        "shares, or the refund on a cancelled market) plus `lp_paid` (its founder LP slice)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "units",
            "type": "u64"
          },
          {
            "name": "sharesPaid",
            "type": "u64"
          },
          {
            "name": "lpPaid",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "launchGraduated",
      "docs": [
        "`graduate_launch` opened the market (with `MarketCreated` beside it). `gross` and `net` are per side (Yes, No):",
        "the pledges and what is left of them after the 5 % launch fee; `reserves` the market's opening reserves."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "gross",
            "type": {
              "array": [
                "u64",
                2
              ]
            }
          },
          {
            "name": "net",
            "type": {
              "array": [
                "u64",
                2
              ]
            }
          },
          {
            "name": "launchFee",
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
      "name": "launchParams",
      "docs": [
        "`propose_launch` terms: the market's metadata and times (as MKT_CREATE's), the funding deadline and the threshold."
      ],
      "type": {
        "kind": "struct",
        "fields": [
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
            "name": "fundingDeadline",
            "type": "i64"
          },
          {
            "name": "threshold",
            "docs": [
              "Gross micro-USDC the pledges must reach."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "launchPledged",
      "docs": [
        "A pledge (TURBO_BET against the launch): `amount` micro-USDC on `side`; `pledged` the totals after it (Yes, No)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "pledged",
            "type": {
              "array": [
                "u64",
                2
              ]
            }
          }
        ]
      }
    },
    {
      "name": "launchProposed",
      "docs": [
        "`propose_launch` created a launch."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "marketId",
            "type": "u64"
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
            "name": "fundingDeadline",
            "type": "i64"
          },
          {
            "name": "threshold",
            "type": "u64"
          },
          {
            "name": "proposer",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "launchWithdrawn",
      "docs": [
        "A withdrawal (TURBO_CLAIM against the launch): `amount` back 1:1; `pledged` the totals after it."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "launch",
            "type": "pubkey"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "pledged",
            "type": {
              "array": [
                "u64",
                2
              ]
            }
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
              "Creator fees taken so far. They stay in `market_credits` and belong to the founder LP units (`founder_lp`;",
              "D-4), or to the whole LP pot on a market created before that field."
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
            "name": "disputer",
            "docs": [
              "The disputer (default: no dispute)."
            ],
            "type": "pubkey"
          },
          {
            "name": "disputeBond",
            "docs": [
              "The dispute bond (micro-USDC, in the vault)."
            ],
            "type": "u64"
          },
          {
            "name": "disputedAt",
            "type": "i64"
          },
          {
            "name": "disputeOutcome",
            "docs": [
              "The outcome the disputer proposed."
            ],
            "type": "u8"
          },
          {
            "name": "disputeClaimed",
            "docs": [
              "The disputer's bond was claimed (or slashed)."
            ],
            "type": "bool"
          },
          {
            "name": "escalationTier",
            "docs": [
              "0, or `TIER_COMMITTEE` once the dispute (or a tied vote) is with the committee."
            ],
            "type": "u8"
          },
          {
            "name": "escalatedAt",
            "docs": [
              "When the committee's clock started: it must decide by `escalated_at + disputed_timeout` (T-2)."
            ],
            "type": "i64"
          },
          {
            "name": "committeeOutcome",
            "docs": [
              "The committee's decision (valid with `FLAG_COMMITTEE_FINALIZED`)."
            ],
            "type": "u8"
          },
          {
            "name": "committeeAt",
            "docs": [
              "When the committee decided."
            ],
            "type": "i64"
          },
          {
            "name": "resolvedBy",
            "docs": [
              "`BY_*`: who set the winner (0 until resolved)."
            ],
            "type": "u8"
          },
          {
            "name": "bondPool",
            "docs": [
              "Bonds this market holds in the vault: the votes' and the dispute's, less what claims paid out. After a",
              "resolution it also holds the losing bonds until the winners claim their share (K-2)."
            ],
            "type": "u64"
          },
          {
            "name": "resolverReward",
            "docs": [
              "The resolver reward still owed: set aside from `protocol_fees` at resolution and paid out pro rata by stake",
              "with the winning bonds' claims (`advance::voter_reward`; N-23: pulled, not pushed). It is part of the vault's",
              "books, never of `withdraw_fees`."
            ],
            "type": "u64"
          },
          {
            "name": "winClaimed",
            "docs": [
              "Winning stake (bonds on the winning side) already claimed: when it reaches the whole winning stake, the",
              "rounding dust left in `bond_pool` goes to the fee pot."
            ],
            "type": "u64"
          },
          {
            "name": "parlayLeg",
            "docs": [
              "The admin approved this market as a parlay leg (`set_parlay_leg`, NEAR `set_parlay_leg`). Open tickets are",
              "not affected when it is withdrawn."
            ],
            "type": "bool"
          },
          {
            "name": "parlayLegCapBps",
            "docs": [
              "The share (basis points) of this market's depth that one ticket may pay (K-1); 0 = the default in",
              "`ParlayGlobals.default_leg_cap_bps`."
            ],
            "type": "u16"
          },
          {
            "name": "founderLp",
            "docs": [
              "Founder LP units outstanding: the LP minted to the creator by MKT_CREATE (kind-3 note, sub 1). The creator fee",
              "pot belongs to these units alone. 0 on a market created before this field (its creator fees stay in the",
              "shared LP pot, as before)."
            ],
            "type": "u64"
          },
          {
            "name": "creatorPaid",
            "docs": [
              "Creator fees already paid out to founder LP withdrawals."
            ],
            "type": "u64"
          },
          {
            "name": "parlayExposure",
            "docs": [
              "Σ payout of the parlay tickets that use this market as a leg and are still ACTIVE (booked at PARLAY_BUY,",
              "released when `settle_ticket` settles the ticket): the aggregate leg cap's running total."
            ],
            "type": "u64"
          },
          {
            "name": "launchLpRate",
            "docs": [
              "Founder LP units per pledged micro-USDC of each side (Yes, No), × `launch::LP_RATE_ONE`: set by",
              "`graduate_launch`, read by a launch note's exit, so the exit needs only this account. Nothing is reserved",
              "after it: a later field needs a side account."
            ],
            "type": {
              "array": [
                "u32",
                2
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
              "Initial liquidity, in micro-USDC: what the creator put in less the creation fee."
            ],
            "type": "u64"
          },
          {
            "name": "lp",
            "docs": [
              "LP units minted to the creator."
            ],
            "type": "u64"
          },
          {
            "name": "creationFee",
            "docs": [
              "The creation fee booked into the market's protocol fee pot (economics stage; appended, so a decoder of the",
              "older prefix still reads it). 0 while `VenueConfig.creation_fee` is 0."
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
      "name": "parlayConfigSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "enabled",
            "type": "bool"
          },
          {
            "name": "minStake",
            "type": "u64"
          },
          {
            "name": "maxPayout",
            "type": "u64"
          },
          {
            "name": "feeBps",
            "type": "u16"
          },
          {
            "name": "maxCombinedOddsBps",
            "type": "u64"
          },
          {
            "name": "defaultLegCapBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "parlayGlobals",
      "docs": [
        "The house pool and its limits (NEAR `ParlayGlobals`, one token: USDC). `pool` and `fees` are USDC the vault",
        "holds for parlays: the solvency rule counts both."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "enabled",
            "docs": [
              "PARLAY_BUY is refused while false (claims and `settle_ticket` never are)."
            ],
            "type": "bool"
          },
          {
            "name": "pool",
            "docs": [
              "USDC backing the open tickets: funded by the admin, plus every stake, less every payout and refund."
            ],
            "type": "u64"
          },
          {
            "name": "exposure",
            "docs": [
              "What the open tickets could still cost the pool: Σ payout of active and won-unclaimed tickets, plus Σ stake of",
              "cancelled-unclaimed ones. `pool × 10,000 ≥ exposure × 11,000` after every buy and withdrawal."
            ],
            "type": "u64"
          },
          {
            "name": "fees",
            "docs": [
              "The 2 % win fees, held for `veiled`'s Treasury until `withdraw_parlay_fees`."
            ],
            "type": "u64"
          },
          {
            "name": "minStake",
            "type": "u64"
          },
          {
            "name": "maxPayout",
            "type": "u64"
          },
          {
            "name": "feeBps",
            "docs": [
              "Fee on a won ticket's payout. A ticket keeps the fee it was bought under."
            ],
            "type": "u16"
          },
          {
            "name": "defaultLegCapBps",
            "docs": [
              "Cap of one ticket's payout per leg, in basis points of the leg's depth, for markets without their own cap."
            ],
            "type": "u16"
          },
          {
            "name": "maxCombinedOddsBps",
            "type": "u64"
          },
          {
            "name": "tickets",
            "docs": [
              "Tickets bought (a counter for the indexer)."
            ],
            "type": "u64"
          },
          {
            "name": "activeTickets",
            "docs": [
              "Tickets not settled yet (status ACTIVE)."
            ],
            "type": "u64"
          },
          {
            "name": "legMarginBps",
            "docs": [
              "The house margin on each leg: a leg is priced at `odds × (10,000 − leg_margin_bps) / 10,000` (fair odds are",
              "`1 / price`), so the pool has an edge that grows with the number of legs. 0 = fair odds."
            ],
            "type": "u16"
          },
          {
            "name": "legExposureCapBps",
            "docs": [
              "Aggregate cap per leg market: the open tickets on one market may together pay at most this share (basis",
              "points) of its depth (`Market.parlay_exposure ≤ depth × cap`). 0 = no aggregate cap (only the per-ticket cap)."
            ],
            "type": "u16"
          },
          {
            "name": "reserved",
            "docs": [
              "Room for future fields (zero)."
            ],
            "type": {
              "array": [
                "u8",
                28
              ]
            }
          }
        ]
      }
    },
    {
      "name": "parlayLegSet",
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
            "name": "approved",
            "type": "bool"
          },
          {
            "name": "capBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "parlayParams",
      "docs": [
        "The pool's settings (`init_parlay`, `set_parlay_config`). `Default` is NEAR's `ParlayGlobals::default()` with the",
        "pool enabled."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "enabled",
            "type": "bool"
          },
          {
            "name": "minStake",
            "docs": [
              "Smallest stake (> 0)."
            ],
            "type": "u64"
          },
          {
            "name": "maxPayout",
            "docs": [
              "Largest payout of one ticket (> 0)."
            ],
            "type": "u64"
          },
          {
            "name": "feeBps",
            "docs": [
              "Fee on a won ticket's payout, at most `MAX_FEE_BPS` (10 %). Applies to tickets bought after the change."
            ],
            "type": "u16"
          },
          {
            "name": "maxCombinedOddsBps",
            "docs": [
              "Largest combined odds: above 1× and at most `MAX_COMBINED_ODDS_BPS` (1,000×)."
            ],
            "type": "u64"
          },
          {
            "name": "defaultLegCapBps",
            "docs": [
              "Per-leg payout cap for markets without their own, 1–10,000 bps of the leg's depth."
            ],
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "parlayPlaced",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "ticket",
            "type": "pubkey"
          },
          {
            "name": "ticketId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "legs",
            "type": {
              "vec": {
                "defined": {
                  "name": "ticketLeg"
                }
              }
            }
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "payout",
            "type": "u64"
          },
          {
            "name": "combinedOddsBps",
            "type": "u64"
          },
          {
            "name": "feeBps",
            "type": "u16"
          },
          {
            "name": "pool",
            "docs": [
              "The pool and its exposure after the buy."
            ],
            "type": "u64"
          },
          {
            "name": "exposure",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "parlayPoolChanged",
      "docs": [
        "The pool was funded (`POOL_FUNDED`), withdrawn from (`POOL_WITHDRAWN`) or its fees swept (`FEES_WITHDRAWN`)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "kind",
            "type": "u8"
          },
          {
            "name": "amount",
            "type": "u64"
          },
          {
            "name": "pool",
            "type": "u64"
          },
          {
            "name": "exposure",
            "type": "u64"
          },
          {
            "name": "fees",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "parlayRiskSet",
      "docs": [
        "`set_parlay_risk`: the house margin per leg and the aggregate cap per leg market (bps of its depth, 0 = none)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "legMarginBps",
            "type": "u16"
          },
          {
            "name": "legExposureCapBps",
            "type": "u16"
          }
        ]
      }
    },
    {
      "name": "parlaySettled",
      "docs": [
        "A ticket left ACTIVE (`settle_ticket`, or the claim that settled it), or was claimed (`paid` > 0)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "ticket",
            "type": "pubkey"
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "legs",
            "type": {
              "vec": {
                "defined": {
                  "name": "ticketLeg"
                }
              }
            }
          },
          {
            "name": "legStates",
            "docs": [
              "Each leg's state at settlement (LEG_PENDING, LEG_WON, LEG_LOST, LEG_CANCELLED)."
            ],
            "type": "bytes"
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "payout",
            "type": "u64"
          },
          {
            "name": "status",
            "docs": [
              "PARLAY_WON, PARLAY_LOST or PARLAY_CANCELLED."
            ],
            "type": "u8"
          },
          {
            "name": "claimed",
            "type": "bool"
          },
          {
            "name": "paid",
            "docs": [
              "USDC paid by this claim (0 for a settlement without a claim)."
            ],
            "type": "u64"
          },
          {
            "name": "fee",
            "docs": [
              "Win fee kept for the Treasury by this claim."
            ],
            "type": "u64"
          },
          {
            "name": "pool",
            "type": "u64"
          },
          {
            "name": "exposure",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "resolved",
      "docs": [
        "A market got its winner. The fields after `by` were added by the resolution stage (appended, so a decoder of",
        "the Stage 1 prefix still reads it)."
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
              "`BY_*`: 1 = admin, 2 = votes (undisputed), 3 = committee, 4 = dispute (the committee sided with the",
              "disputer's proposed outcome)."
            ],
            "type": "u8"
          },
          {
            "name": "actor",
            "docs": [
              "The signer of the instruction that wrote the resolution (for a private action, the caller authority)."
            ],
            "type": "pubkey"
          },
          {
            "name": "resolvedAt",
            "docs": [
              "When the market became resolved (the winner-claim priority window runs from it)."
            ],
            "type": "i64"
          },
          {
            "name": "slashed",
            "docs": [
              "Losing bonds (votes and a wrong dispute) the winning side shares pro rata, or that go to the fee pot when",
              "nobody bonded the winner (K-2)."
            ],
            "type": "u64"
          },
          {
            "name": "slashedToFees",
            "docs": [
              "Part of `slashed` that went to the protocol fee pot because nobody bonded the winning outcome."
            ],
            "type": "u64"
          },
          {
            "name": "resolverReward",
            "docs": [
              "The resolver's reward set aside from the protocol fees; paid with the resolver's bond claim."
            ],
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "roundCancelled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "round",
            "type": "pubkey"
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "byAdmin",
            "docs": [
              "The admin's emergency cancel (else: anyone, after the close window)."
            ],
            "type": "bool"
          },
          {
            "name": "poolUp",
            "type": "u64"
          },
          {
            "name": "poolDown",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "roundClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "round",
            "type": "pubkey"
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "swept",
            "docs": [
              "USDC moved to `veiled`'s Treasury: the fee pot, the payout rounding and any stake unclaimed at the timeout."
            ],
            "type": "u64"
          },
          {
            "name": "feePot",
            "type": "u64"
          },
          {
            "name": "unclaimed",
            "docs": [
              "Stake units still unclaimed (forfeited by the timeout)."
            ],
            "type": "u64"
          },
          {
            "name": "rentTo",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "roundOpened",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "round",
            "type": "pubkey"
          },
          {
            "name": "roundId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "symbol",
            "type": "string"
          },
          {
            "name": "opener",
            "type": "pubkey"
          },
          {
            "name": "priceAccount",
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "price",
            "type": "i64"
          },
          {
            "name": "conf",
            "type": "u64"
          },
          {
            "name": "expo",
            "type": "i32"
          },
          {
            "name": "publishTime",
            "type": "i64"
          },
          {
            "name": "openTs",
            "type": "i64"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "bettingDeadline",
            "type": "i64"
          },
          {
            "name": "closeWindow",
            "type": "i64"
          }
        ]
      }
    },
    {
      "name": "roundSettled",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "round",
            "type": "pubkey"
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "priceAccount",
            "type": "pubkey"
          },
          {
            "name": "price",
            "type": "i64"
          },
          {
            "name": "conf",
            "type": "u64"
          },
          {
            "name": "expo",
            "type": "i32"
          },
          {
            "name": "publishTime",
            "type": "i64"
          },
          {
            "name": "baselinePrice",
            "type": "i64"
          },
          {
            "name": "winner",
            "docs": [
              "UP (1) or DOWN (2); a tie is DOWN."
            ],
            "type": "u8"
          },
          {
            "name": "status",
            "docs": [
              "ROUND_RESOLVED, or ROUND_CANCELLED when the winning side has no stake."
            ],
            "type": "u8"
          },
          {
            "name": "poolUp",
            "type": "u64"
          },
          {
            "name": "poolDown",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "ticket",
      "docs": [
        "One parlay ticket. `asset_id` comes first after the discriminator, laid out like `Market.id`, so `veiled`'s",
        "`market_id_of` reads the ticket's kind-5 asset unchanged."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "assetId",
            "docs": [
              "The `asset` of the ticket's kind-5 note: the low 63 bits of the big-endian `ticket_id`."
            ],
            "type": "u64"
          },
          {
            "name": "ticketId",
            "docs": [
              "`sha256(legs ‖ nf1)`: the PDA seed."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "n",
            "docs": [
              "Number of legs (2–4); `legs[n..]` are zero."
            ],
            "type": "u8"
          },
          {
            "name": "legs",
            "type": {
              "array": [
                {
                  "defined": {
                    "name": "ticketLeg"
                  }
                },
                4
              ]
            }
          },
          {
            "name": "stake",
            "docs": [
              "USDC staked (now in the pool)."
            ],
            "type": "u64"
          },
          {
            "name": "payout",
            "docs": [
              "`stake × combined_odds / 10,000`: the note's amount, paid less the fee if every leg wins."
            ],
            "type": "u64"
          },
          {
            "name": "combinedOddsBps",
            "type": "u64"
          },
          {
            "name": "feeBps",
            "docs": [
              "The win fee at purchase (later config changes never apply to an existing ticket)."
            ],
            "type": "u16"
          },
          {
            "name": "status",
            "docs": [
              "PARLAY_ACTIVE, PARLAY_WON, PARLAY_LOST or PARLAY_CANCELLED."
            ],
            "type": "u8"
          },
          {
            "name": "claimed",
            "type": "bool"
          },
          {
            "name": "createdTs",
            "type": "i64"
          },
          {
            "name": "createdSlot",
            "type": "u64"
          },
          {
            "name": "settledTs",
            "type": "i64"
          },
          {
            "name": "payer",
            "docs": [
              "Paid the rent (the relayer of the buy); gets it back from `close_ticket`."
            ],
            "type": "pubkey"
          },
          {
            "name": "exposureBooked",
            "docs": [
              "The ticket's payout was added to its legs' `Market.parlay_exposure` at purchase (false on a ticket bought",
              "before the aggregate cap existed: `settle_ticket` then has nothing to release)."
            ],
            "type": "bool"
          },
          {
            "name": "reserved",
            "docs": [
              "Room for future fields (zero)."
            ],
            "type": {
              "array": [
                "u8",
                15
              ]
            }
          }
        ]
      }
    },
    {
      "name": "ticketClosed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "ticket",
            "type": "pubkey"
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "status",
            "type": "u8"
          },
          {
            "name": "rentTo",
            "type": "pubkey"
          }
        ]
      }
    },
    {
      "name": "ticketLeg",
      "docs": [
        "One leg of a ticket: the market, the outcome backed and the odds it was priced at (after the house margin: what",
        "the ticket pays)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "marketId",
            "type": "u64"
          },
          {
            "name": "outcome",
            "type": "u8"
          },
          {
            "name": "oddsBps",
            "type": "u64"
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
            "docs": [
              "Refused by `propose_config` since the resolution stage: the quorum changes only together with its committee",
              "(`set_committee`), which checks it against the member count. Kept so the layout and the ABI stay put."
            ],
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
          },
          {
            "name": "bondFloorBps",
            "docs": [
              "Resolution stage. Last, so a Stage 1 account (15 options, then zero `reserved` bytes) reads it as `None`;",
              "its 3 bytes of space come out of `VenueConfig.reserved`."
            ],
            "type": {
              "option": "u16"
            }
          }
        ]
      }
    },
    {
      "name": "tradingClosed",
      "docs": [
        "Trading ended before the close time (`close_trading`, or `close_market` by the admin or trading closer)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "by",
            "type": "pubkey"
          },
          {
            "name": "previousCloseTs",
            "type": "i64"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "evidence",
            "docs": [
              "A link to the reasoning (≤ 300 bytes; empty when none)."
            ],
            "type": "string"
          }
        ]
      }
    },
    {
      "name": "turboBet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "round",
            "type": "pubkey"
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "amount",
            "docs": [
              "USDC in (after the relayer fee), the 0.5 % fee and the net stake minted."
            ],
            "type": "u64"
          },
          {
            "name": "fee",
            "type": "u64"
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "poolUp",
            "type": "u64"
          },
          {
            "name": "poolDown",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "turboClaimed",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "round",
            "type": "pubkey"
          },
          {
            "name": "assetId",
            "type": "u64"
          },
          {
            "name": "side",
            "type": "u8"
          },
          {
            "name": "stake",
            "type": "u64"
          },
          {
            "name": "payout",
            "type": "u64"
          },
          {
            "name": "status",
            "docs": [
              "ROUND_RESOLVED (a win) or ROUND_CANCELLED (a refund)."
            ],
            "type": "u8"
          }
        ]
      }
    },
    {
      "name": "turboFeed",
      "docs": [
        "One symbol's oracle source (Pyth or Chainlink) and round settings. A round copies the price account, feed id and",
        "close window when it opens, so a later `set_turbo_feed` never changes how an open round settles (nor which oracle",
        "it settles on)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "symbolLen",
            "type": "u8"
          },
          {
            "name": "symbol",
            "docs": [
              "The symbol's bytes, zero-padded."
            ],
            "type": {
              "array": [
                "u8",
                16
              ]
            }
          },
          {
            "name": "priceAccount",
            "docs": [
              "The oracle account: a Pyth `PriceUpdateV2` (owned by the Pyth receiver), e.g. the sponsored SOL/USD account, or",
              "a Chainlink `Transmissions` feed account (owned by the Chainlink store), e.g. devnet SOL/USD."
            ],
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "docs": [
              "The Pyth feed id the account must carry; for a Chainlink feed, the 32 bytes of `price_account` itself."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "duration",
            "docs": [
              "Seconds a round runs (60–3,600). `open_ts` is a multiple of it."
            ],
            "type": "i64"
          },
          {
            "name": "closeWindow",
            "docs": [
              "Seconds after `close_ts` in which the close price must be published and the settle must land."
            ],
            "type": "i64"
          },
          {
            "name": "enabled",
            "docs": [
              "`open_round` refuses a disabled feed (open rounds still settle)."
            ],
            "type": "bool"
          },
          {
            "name": "reserved",
            "docs": [
              "Room for future fields (zero)."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          }
        ]
      }
    },
    {
      "name": "turboFeedParams",
      "docs": [
        "`set_turbo_feed` settings."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "priceAccount",
            "docs": [
              "The oracle account rounds read: a Pyth `PriceUpdateV2` (owned by the Pyth receiver) or a Chainlink",
              "`Transmissions` account (owned by the Chainlink store); owner and identity are checked on every use."
            ],
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "docs": [
              "The Pyth feed id the account must carry; for a Chainlink feed, the 32 bytes of `price_account` itself."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "duration",
            "docs": [
              "Round length in seconds (60–3,600); 0 selects the 5-minute default."
            ],
            "type": "i64"
          },
          {
            "name": "closeWindow",
            "docs": [
              "Seconds after `close_ts` that the close price may be published and settled (60–300; Pyth BTC/USD ≥ 150; a",
              "Chainlink feed, `feed_id == price_account`, ≥ 20)."
            ],
            "type": "i64"
          },
          {
            "name": "enabled",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "turboFeedSet",
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "feed",
            "type": "pubkey"
          },
          {
            "name": "symbol",
            "type": "string"
          },
          {
            "name": "priceAccount",
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "duration",
            "type": "i64"
          },
          {
            "name": "closeWindow",
            "type": "i64"
          },
          {
            "name": "enabled",
            "type": "bool"
          }
        ]
      }
    },
    {
      "name": "turboRound",
      "docs": [
        "One pari-mutuel UP/DOWN round. `asset_id` comes first after the discriminator, laid out like `Market.id`, so",
        "`veiled`'s `market_id_of` reads a round's id unchanged."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "assetId",
            "docs": [
              "The `asset` of this round's kind-4 notes: the low 63 bits of the big-endian `round_id`."
            ],
            "type": "u64"
          },
          {
            "name": "roundId",
            "docs": [
              "`sha256(symbol ‖ open_ts i64 LE)`: the PDA seed."
            ],
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "status",
            "docs": [
              "ROUND_ACTIVE, ROUND_RESOLVED or ROUND_CANCELLED."
            ],
            "type": "u8"
          },
          {
            "name": "winner",
            "docs": [
              "UP or DOWN once settled (also kept when no one backed it and the round cancelled); 0 otherwise."
            ],
            "type": "u8"
          },
          {
            "name": "symbolLen",
            "type": "u8"
          },
          {
            "name": "symbol",
            "type": {
              "array": [
                "u8",
                16
              ]
            }
          },
          {
            "name": "opener",
            "docs": [
              "Paid the rent; gets it back on `close_round`."
            ],
            "type": "pubkey"
          },
          {
            "name": "priceAccount",
            "docs": [
              "Copied from the feed at open: the only account and feed the round settles from."
            ],
            "type": "pubkey"
          },
          {
            "name": "feedId",
            "type": {
              "array": [
                "u8",
                32
              ]
            }
          },
          {
            "name": "closeWindow",
            "type": "i64"
          },
          {
            "name": "baselinePrice",
            "type": "i64"
          },
          {
            "name": "baselineConf",
            "type": "u64"
          },
          {
            "name": "baselineExpo",
            "type": "i32"
          },
          {
            "name": "baselinePublishTime",
            "type": "i64"
          },
          {
            "name": "openTs",
            "type": "i64"
          },
          {
            "name": "closeTs",
            "type": "i64"
          },
          {
            "name": "bettingDeadline",
            "docs": [
              "The first second at which bets are refused: `close_ts − duration / 5`."
            ],
            "type": "i64"
          },
          {
            "name": "poolUp",
            "docs": [
              "Net stakes on UP and DOWN."
            ],
            "type": "u64"
          },
          {
            "name": "poolDown",
            "type": "u64"
          },
          {
            "name": "feePot",
            "docs": [
              "The 0.5 % bet fees; swept to `veiled`'s Treasury by `close_round`."
            ],
            "type": "u64"
          },
          {
            "name": "betsUp",
            "type": "u32"
          },
          {
            "name": "betsDown",
            "type": "u32"
          },
          {
            "name": "closePrice",
            "type": "i64"
          },
          {
            "name": "closeConf",
            "type": "u64"
          },
          {
            "name": "closePublishTime",
            "type": "i64"
          },
          {
            "name": "payoutPool",
            "docs": [
              "`pool_up + pool_down` at settle (or cancel): what the winners split."
            ],
            "type": "u64"
          },
          {
            "name": "winningStake",
            "docs": [
              "The winning side's pool at settle (0 when cancelled)."
            ],
            "type": "u64"
          },
          {
            "name": "claimedUp",
            "docs": [
              "Stake units already claimed (won or refunded), per side."
            ],
            "type": "u64"
          },
          {
            "name": "claimedDown",
            "type": "u64"
          },
          {
            "name": "paidOut",
            "docs": [
              "USDC paid out by TURBO_CLAIM."
            ],
            "type": "u64"
          },
          {
            "name": "settledAt",
            "docs": [
              "When the round was settled or cancelled (the claim timeout runs from it)."
            ],
            "type": "i64"
          },
          {
            "name": "reserved",
            "type": {
              "array": [
                "u8",
                16
              ]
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
              "Outcome 1..4; LP_WITHDRAW: the LP class it spends (0 regular, 1 founder); LP_ADD 0; CREATE the outcome",
              "count n (also in `extra`, which the venue reads)."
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
              "MKT_CREATE: `n u8 || close_ts i64 LE || resolution_deadline i64 LE || metadata_hash [32]`; PARLAY_BUY:",
              "`nf1 [32] || outcome_1 … outcome_n`; EVIDENCE_COMMIT: `nf1 [32] || content_hash [32]`. Empty otherwise."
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
              "The creator share. It accrues to the market's founder LP (the creator's own LP note), never to a public",
              "wallet (D-4); on a market created before `Market.founder_lp`, to the whole LP pot."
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
            "name": "bondFloorBps",
            "docs": [
              "K-2: a vote's bond is at least this share of the market's collateral (`market_credits`), basis points.",
              "0 on a Stage 1 account until a timelocked update sets it; `initialize` writes `DEFAULT_BOND_FLOOR_BPS`."
            ],
            "type": "u16"
          },
          {
            "name": "creationFee",
            "docs": [
              "Taken from every MKT_CREATE on top of the liquidity, into the new market's protocol fee pot: half of it (the",
              "`resolver_reward_bps` share) pays the voters who resolve the market, the rest goes to Treasury (micro-USDC)."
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
                115
              ]
            }
          }
        ]
      }
    },
    {
      "name": "vote",
      "docs": [
        "A bonded vote, PDA `[\"vote\", market, voter]` (N-19). One per voter per market; the voter pays its rent and gets",
        "it back when the claim closes it."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "version",
            "type": "u8"
          },
          {
            "name": "bump",
            "type": "u8"
          },
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "voter",
            "type": "pubkey"
          },
          {
            "name": "outcome",
            "docs": [
              "1-based outcome."
            ],
            "type": "u8"
          },
          {
            "name": "first",
            "docs": [
              "The first bond on this outcome (NEAR's first voter). Kept for the layout and the record: since the economics",
              "stage every winning bond shares the resolver reward pro rata, so it no longer decides who is paid."
            ],
            "type": "bool"
          },
          {
            "name": "bond",
            "docs": [
              "Micro-USDC bonded."
            ],
            "type": "u64"
          },
          {
            "name": "reward",
            "docs": [
              "The resolver reward credited to this vote (its pro-rata share, at claim time; N-23)."
            ],
            "type": "u64"
          },
          {
            "name": "votedAt",
            "type": "i64"
          },
          {
            "name": "evidence",
            "docs": [
              "A link to the reasoning behind the vote (e.g. the AI resolver's signed receipt), ≤ 300 bytes."
            ],
            "type": "string"
          }
        ]
      }
    },
    {
      "name": "voted",
      "docs": [
        "A bonded vote (N-19)."
      ],
      "type": {
        "kind": "struct",
        "fields": [
          {
            "name": "market",
            "type": "pubkey"
          },
          {
            "name": "voter",
            "type": "pubkey"
          },
          {
            "name": "outcome",
            "type": "u8"
          },
          {
            "name": "bond",
            "docs": [
              "Micro-USDC moved from the voter into the vault."
            ],
            "type": "u64"
          },
          {
            "name": "first",
            "docs": [
              "The first bond on this outcome. Informational since the economics stage: every winning bond shares the",
              "resolver reward pro rata (`advance::voter_reward`)."
            ],
            "type": "bool"
          },
          {
            "name": "evidence",
            "type": "string"
          },
          {
            "name": "votingDeadline",
            "type": "i64"
          },
          {
            "name": "disputeDeadline",
            "type": "i64"
          },
          {
            "name": "totalVoters",
            "type": "u8"
          },
          {
            "name": "totalBonded",
            "type": "u64"
          }
        ]
      }
    },
    {
      "name": "votesCounted",
      "docs": [
        "The vote was counted (`outcome` 0: a tie, which goes to the committee)."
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
            "name": "totalVoters",
            "type": "u8"
          },
          {
            "name": "totalBonded",
            "type": "u64"
          },
          {
            "name": "disputeDeadline",
            "type": "i64"
          }
        ]
      }
    }
  ]
};

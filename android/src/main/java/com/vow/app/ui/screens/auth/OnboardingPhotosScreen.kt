package com.vow.app.ui.screens.auth

import androidx.compose.foundation.layout.Arrangement
import androidx.compose.foundation.layout.Column
import androidx.compose.foundation.layout.fillMaxSize
import androidx.compose.foundation.layout.padding
import androidx.compose.foundation.layout.Row
import androidx.compose.foundation.layout.size
import androidx.compose.foundation.lazy.LazyColumn
import androidx.compose.foundation.lazy.items
import androidx.compose.material3.Button
import androidx.compose.material3.Text
import androidx.compose.material3.Card
import androidx.compose.material3.Icon
import androidx.compose.material3.IconButton
import androidx.compose.runtime.Composable
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.remember
import androidx.compose.runtime.setValue
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.draw.clip
import androidx.compose.ui.graphics.Color
import androidx.compose.ui.unit.dp
import androidx.compose.ui.unit.sp
import com.vow.app.ui.theme.VowColors
import com.vow.app.ui.theme.VowShapes

@Composable
fun OnboardingPhotosScreen(
    onNext: () -> Unit
) {
    var photos by remember { mutableStateOf<List<String>>(emptyList()) }

    Column(
        modifier = Modifier.fillMaxSize().padding(24.dp),
        verticalArrangement = Arrangement.Top,
        horizontalAlignment = Alignment.CenterHorizontally
    ) {
        Text(
            text = "Step 4 of 8",
            fontSize = 14.sp,
            color = VowColors.OnSurfaceVariant
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "Add your photos",
            fontSize = 28.sp,
            fontWeight = androidx.compose.ui.text.font.FontWeight.Bold,
            color = VowColors.OnBackground,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))

        Text(
            text = "Add at least 1 photo, up to 6. You can reorder them.",
            fontSize = 16.sp,
            color = VowColors.OnSurfaceVariant,
            textAlign = androidx.compose.ui.text.style.TextAlign.Center
        )

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(24.dp))

        LazyColumn(
            modifier = Modifier.fillMaxWidth(),
            horizontalAlignment = Alignment.CenterHorizontally,
            verticalArrangement = Arrangement.spacedBy(12.dp)
        ) {
            items(photos.count() + 1) { index ->
                if (index < photos.count()) {
                    Card(
                        modifier = Modifier.size(120.dp),
                        shape = VowShapes.medium,
                        colors = androidx.compose.material3.CardDefaults.cardColors(containerColor = VowColors.SurfaceVariant)
                    ) {
                        androidx.compose.foundation.layout.Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .clip(VowShapes.medium)
                        ) {
                            // Photo placeholder
                            androidx.compose.foundation.layout.Box(
                                modifier = Modifier
                                    .fillMaxSize()
                                    .background(Color.Gray)
                            )

                            IconButton(
                                onClick = { photos = photos.filterIndexed { i, _ -> i != index } },
                                modifier = Modifier.align(Alignment.TopEnd).padding(8.dp)
                            ) {
                                Icon(
                                    imageVector = androidx.compose.material.icons.Icons.Default.Close,
                                    contentDescription = "Remove photo",
                                    tint = VowColors.OnSurface
                                )
                            }
                        }
                    }
                } else if (photos.count() < 6) {
                    // Add photo button
                    Card(
                        modifier = Modifier.size(120.dp),
                        shape = VowShapes.medium,
                        colors = androidx.compose.material3.CardDefaults.cardColors(
                            containerColor = VowColors.Primary.copy(alpha = 0.1f),
                            contentColor = VowColors.Primary
                        ),
                        onClick = { /* Open image picker */ }
                    ) {
                        androidx.compose.foundation.layout.Box(
                            modifier = Modifier
                                .fillMaxSize()
                                .clip(VowShapes.medium)
                        ) {
                            Column(
                                modifier = Modifier.fillMaxSize(),
                                verticalArrangement = Arrangement.Center,
                                horizontalAlignment = Alignment.CenterHorizontally
                            ) {
                                Icon(
                                    imageVector = androidx.compose.material.icons.Icons.Default.Add,
                                    contentDescription = "Add photo",
                                    tint = VowColors.Primary
                                )
                                androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.padding(8.dp))
                                Text(
                                    text = "Add Photo",
                                    fontSize = 14.sp,
                                    color = VowColors.Primary,
                                    fontWeight = androidx.compose.ui.text.font.FontWeight.Medium
                                )
                            }
                        }
                    }
                }
            }
        }

        androidx.compose.foundation.layout.Spacer(modifier = androidx.compose.foundation.layout.weight(1f))

        Button(
            onClick = { if (photos.isNotEmpty()) onNext() },
            modifier = Modifier.fillMaxWidth(),
            enabled = photos.isNotEmpty(),
            colors = androidx.compose.material3.ButtonDefaults.buttonColors(
                containerColor = VowColors.Primary,
                disabledContainerColor = VowColors.OnSurfaceMuted.copy(alpha = 0.3f)
            )
        ) {
            Text("Continue", fontWeight = androidx.compose.ui.text.font.FontWeight.Medium, color = VowColors.OnPrimary)
        }
    }
}